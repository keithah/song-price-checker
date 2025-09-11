import { firefox } from 'playwright';
import csv from 'csv-parser';
import createCsvWriter from 'csv-writer';
import fs from 'fs';
import path from 'path';

class PriceChecker {
  constructor() {
    this.browser = null;
    this.context = null;
  }

  async init() {
    try {
      if (this.browser) {
        await this.close();
      }
      
      this.browser = await firefox.launch({
        headless: true,
        firefoxUserPrefs: {
          'dom.webdriver.enabled': false,
          'useAutomationExtension': false,
          'general.platform.override': 'MacIntel',
          'general.useragent.override': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:109.0) Gecko/20100101 Firefox/109.0'
        }
      });
      
      this.context = await this.browser.newContext({
        userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:109.0) Gecko/20100101 Firefox/109.0',
        viewport: { width: 1920, height: 1080 },
        locale: 'en-US'
      });
    } catch (error) {
      console.error('Failed to initialize browser:', error.message);
      throw error;
    }
  }

  // Aggressive term cleaning
  cleanSearchTerm(term) {
    return term
      .replace(/\([^)]*\)/g, '') // Remove all parentheses
      .replace(/\[[^\]]*\]/g, '') // Remove all brackets
      .replace(/["""'']/g, '') // Remove quotes
      .replace(/\s*-\s*.*$/g, '') // Remove everything after dash
      .replace(/\s*\|\s*.*$/g, '') // Remove everything after pipe
      .replace(/\s*\/\s*/g, ' ') // Replace slashes with spaces
      .replace(/&/g, '') // Remove ampersands
      .replace(/\b(feat|ft|featuring|with|and)\b/gi, '') // Remove collaboration words
      .replace(/\b(remix|edit|mix|version|remaster|live|demo)\b/gi, '') // Remove version info
      .replace(/\b(explicit|clean|radio|album)\b/gi, '') // Remove format info
      .replace(/[^\w\s]/g, ' ') // Replace special chars with spaces
      .replace(/\s+/g, ' ') // Normalize spaces
      .trim();
  }

  // Generate many search variations
  generateSearchVariations(artist, title) {
    const variations = [];
    
    // Clean versions
    const cleanArtist = this.cleanSearchTerm(artist || '');
    const cleanTitle = this.cleanSearchTerm(title || '');
    
    // Basic combinations
    if (cleanArtist && cleanTitle) {
      variations.push(`${cleanArtist} ${cleanTitle}`);
    }
    
    // Title-only searches (for well-known songs)
    if (cleanTitle.length > 3) {
      variations.push(cleanTitle);
    }
    
    // Artist-only searches (for popular artists)
    if (cleanArtist.length > 3) {
      variations.push(cleanArtist);
    }
    
    // First word of title (for distinctive titles)
    const titleWords = cleanTitle.split(' ');
    if (titleWords.length > 1 && titleWords[0].length > 3) {
      variations.push(`${cleanArtist} ${titleWords[0]}`);
    }
    
    // Handle collaborations - try first artist only
    if (artist && (artist.includes('&') || artist.includes('feat') || artist.includes('ft'))) {
      const firstArtist = this.cleanSearchTerm(artist.split(/[&,]|feat|ft/i)[0]);
      if (firstArtist && cleanTitle) {
        variations.push(`${firstArtist} ${cleanTitle}`);
      }
    }
    
    // Handle long titles - try first few words
    if (titleWords.length > 3) {
      const shortTitle = titleWords.slice(0, 3).join(' ');
      variations.push(`${cleanArtist} ${shortTitle}`);
    }
    
    // Genre-specific strategies
    if (cleanTitle.includes('christmas') || cleanTitle.includes('jingle')) {
      variations.push(`${cleanTitle} christmas song`);
    }
    
    // Try without artist if artist is very complex
    if (cleanArtist.split(' ').length > 3) {
      variations.push(cleanTitle);
    }
    
    // Remove duplicates and limit
    return [...new Set(variations)].slice(0, 5);
  }

  async searchAmazonMusic(searchTerm) {
    if (!this.context) {
      await this.init();
    }

    let page;
    try {
      page = await this.context.newPage();
    } catch (error) {
      await this.init();
      page = await this.context.newPage();
    }

    try {
      const searchUrl = `https://www.amazon.com/s?k=${encodeURIComponent(searchTerm)}&i=digital-music`;
      
      await page.goto(searchUrl, { waitUntil: 'domcontentloaded', timeout: 15000 });
      await page.waitForTimeout(600);
      
      const results = await page.evaluate((searchTerm) => {
        const resultElements = document.querySelectorAll('[data-component-type="s-search-result"]');
        const foundResults = [];
        
        // Check more results
        for (let i = 0; i < Math.min(12, resultElements.length); i++) {
          const result = resultElements[i];
          
          const title = result.querySelector('h2')?.textContent?.trim() || '';
          const allText = result.textContent;
          const priceMatches = allText.match(/\$\d+\.\d{2}/g) || [];
          
          if (title && priceMatches.length > 0) {
            // More aggressive relevance scoring
            const searchWords = searchTerm.toLowerCase().split(' ').filter(w => w.length > 2);
            const titleLower = title.toLowerCase();
            
            let relevanceScore = 0;
            let partialMatches = 0;
            
            for (const word of searchWords) {
              if (titleLower.includes(word)) {
                relevanceScore += 1;
              } else {
                // Check for partial matches (first 3+ chars)
                if (word.length >= 4) {
                  const partial = word.substring(0, Math.max(3, word.length - 1));
                  if (titleLower.includes(partial)) {
                    partialMatches += 0.3;
                  }
                }
              }
            }
            
            relevanceScore = (relevanceScore + partialMatches) / searchWords.length;
            
            // Be more accepting of results
            const price = parseFloat(priceMatches[0].replace('$', ''));
            let typeBonus = 0;
            
            // Prefer single tracks but don't exclude albums
            if (price <= 2.00) {
              typeBonus += 0.2;
            } else if (price <= 15.00) {
              typeBonus += 0.1; // Still acceptable
            }
            
            // Less harsh penalties
            if (titleLower.includes('karaoke') || titleLower.includes('tribute')) {
              typeBonus -= 0.15; // Reduced penalty
            }
            
            // Bonus for common music indicators
            if (titleLower.includes('explicit') || titleLower.includes('clean') || 
                titleLower.includes('single') || titleLower.includes('album')) {
              typeBonus += 0.1;
            }
            
            const finalScore = relevanceScore + typeBonus;
            
            foundResults.push({
              title: title,
              price: priceMatches[0],
              relevanceScore: finalScore,
              url: window.location.href
            });
          }
        }
        
        foundResults.sort((a, b) => b.relevanceScore - a.relevanceScore);
        return foundResults;
      }, searchTerm);

      await page.close();
      
      // Lower threshold for acceptance
      if (results.length > 0 && results[0].relevanceScore > 0.25) {
        const bestMatch = results[0];
        return { 
          found: true, 
          title: bestMatch.title, 
          price: bestMatch.price,
          relevanceScore: bestMatch.relevanceScore,
          url: bestMatch.url
        };
      } else {
        return { found: false };
      }
      
    } catch (error) {
      await page.close();
      return { found: false, error: error.message };
    }
  }

  // Try alternative Amazon search strategies
  async searchAmazonAlternative(searchTerm) {
    if (!this.context) {
      await this.init();
    }

    let page;
    try {
      page = await this.context.newPage();
    } catch (error) {
      await this.init();
      page = await this.context.newPage();
    }

    try {
      // Try broader Amazon search (not just digital-music)
      const searchUrl = `https://www.amazon.com/s?k=${encodeURIComponent(searchTerm + ' music')}&i=aps`;
      
      await page.goto(searchUrl, { waitUntil: 'domcontentloaded', timeout: 15000 });
      await page.waitForTimeout(600);
      
      const results = await page.evaluate((searchTerm) => {
        const resultElements = document.querySelectorAll('[data-component-type="s-search-result"]');
        const foundResults = [];
        
        for (let i = 0; i < Math.min(8, resultElements.length); i++) {
          const result = resultElements[i];
          
          const title = result.querySelector('h2')?.textContent?.trim() || '';
          const allText = result.textContent;
          
          // Look for music-related indicators
          if (title && (allText.includes('MP3') || allText.includes('Digital') || 
                       allText.includes('Music') || allText.includes('Song') ||
                       allText.includes('Album') || allText.includes('Single'))) {
            
            const priceMatches = allText.match(/\$\d+\.\d{2}/g) || [];
            
            if (priceMatches.length > 0) {
              const searchWords = searchTerm.toLowerCase().split(' ').filter(w => w.length > 2);
              const titleLower = title.toLowerCase();
              
              let relevanceScore = 0;
              for (const word of searchWords) {
                if (titleLower.includes(word)) {
                  relevanceScore += 1;
                }
              }
              relevanceScore = relevanceScore / searchWords.length;
              
              if (relevanceScore > 0.2) {
                foundResults.push({
                  title: title,
                  price: priceMatches[0],
                  relevanceScore: relevanceScore,
                  url: window.location.href
                });
              }
            }
          }
        }
        
        foundResults.sort((a, b) => b.relevanceScore - a.relevanceScore);
        return foundResults;
      }, searchTerm);

      await page.close();
      
      if (results.length > 0) {
        const bestMatch = results[0];
        return { 
          found: true, 
          title: bestMatch.title, 
          price: bestMatch.price,
          relevanceScore: bestMatch.relevanceScore,
          url: bestMatch.url
        };
      } else {
        return { found: false };
      }
      
    } catch (error) {
      await page.close();
      return { found: false, error: error.message };
    }
  }

  // Try all strategies aggressively
  async checkAmazon(artist, title, searchTerm) {
    // If searchTerm provided, use it; otherwise generate variations
    let variations = [];
    if (searchTerm) {
      variations = [searchTerm];
    } else if (artist && title) {
      variations = this.generateSearchVariations(artist, title);
    } else {
      return [];
    }
    
    console.log(`   Generated ${variations.length} search variations`);
    
    // Try each variation on digital-music first
    for (let i = 0; i < variations.length; i++) {
      const term = variations[i];
      console.log(`   ${i + 1}. "${term}"`);
      
      const result = await this.searchAmazonMusic(term);
      
      if (result.found) {
        console.log(`   ✅ Found with digital-music search!`);
        return [{
          price: result.price,
          title: result.title,
          url: result.url,
          relevanceScore: result.relevanceScore
        }];
      }
      
      await new Promise(resolve => setTimeout(resolve, 300));
    }
    
    // If nothing found, try alternative broader search on best variation
    if (variations.length > 0) {
      console.log(`   Trying broader Amazon search...`);
      const result = await this.searchAmazonAlternative(variations[0]);
      
      if (result.found) {
        console.log(`   ✅ Found with broader search!`);
        return [{
          price: result.price,
          title: result.title,
          url: result.url,
          relevanceScore: result.relevanceScore
        }];
      }
    }
    
    return [];
  }

  async close() {
    try {
      if (this.context) {
        await this.context.close();
      }
    } catch (error) {
      // Ignore close errors
    }
    
    try {
      if (this.browser) {
        await this.browser.close();
      }
    } catch (error) {
      // Ignore close errors
    }
    
    this.context = null;
    this.browser = null;
  }
}

async function main() {
  const args = process.argv.slice(2);
  
  if (args.length === 0) {
    console.log('Usage: node price-check-fixed.js <artist> <title>');
    console.log('       node price-check-fixed.js <search-term>');
    console.log('       node price-check-fixed.js --csv <csv-file>');
    return;
  }

  const checker = new PriceChecker();
  
  try {
    await checker.init();
    
    if (args[0] === '--csv' && args[1]) {
      // Process CSV file
      const csvFile = args[1];
      const results = [];
      
      console.log(`📊 Processing CSV file: ${csvFile}`);
      
      return new Promise((resolve, reject) => {
        fs.createReadStream(csvFile)
          .pipe(csv())
          .on('data', (row) => {
            results.push(row);
          })
          .on('end', async () => {
            console.log(`📋 Found ${results.length} songs to process`);
            
            const outputFile = csvFile.replace('.csv', '_updated.csv');
            const csvWriter = createCsvWriter.createObjectCsvWriter({
              path: outputFile,
              header: Object.keys(results[0]).concat(['amazonPrice', 'amazonUrl', 'amazonTitle', 'relevanceScore']).map(key => ({id: key, title: key}))
            });
            
            let processed = 0;
            const updatedResults = [];
            
            for (const row of results) {
              const artist = row.artist;
              const title = row.title;
              const searchTerm = row.searchTerm;
              
              console.log(`\n${++processed}/${results.length}. ${artist} - ${title}`);
              
              try {
                const amazonResults = await checker.checkAmazon(artist, title, searchTerm);
                
                if (amazonResults.length > 0) {
                  const result = amazonResults[0];
                  row.amazonPrice = result.price;
                  row.amazonUrl = result.url;
                  row.amazonTitle = result.title;
                  row.relevanceScore = (result.relevanceScore * 100).toFixed(1) + '%';
                  console.log(`✅ FOUND: "${result.title}" - ${result.price} (${row.relevanceScore} relevance)`);
                } else {
                  row.amazonPrice = '';
                  row.amazonUrl = '';
                  row.amazonTitle = '';
                  row.relevanceScore = '';
                  console.log(`❌ Not found after aggressive search`);
                }
                
                updatedResults.push(row);
                
                // Shorter delay between requests
                await new Promise(resolve => setTimeout(resolve, 800));
                
                // Refresh browser context less frequently
                if (processed % 20 === 0 && processed < results.length) {
                  console.log(`🔄 Refreshing browser context after ${processed} searches...`);
                  await checker.close();
                  await checker.init();
                }
                
              } catch (error) {
                console.error(`❌ Error processing "${artist} - ${title}": ${error.message}`);
                row.amazonPrice = '';
                row.amazonUrl = '';
                row.amazonTitle = '';
                row.relevanceScore = '';
                updatedResults.push(row);
              }
            }
            
            await csvWriter.writeRecords(updatedResults);
            console.log(`\n✅ Results saved to: ${outputFile}`);
            
            // Summary
            const found = updatedResults.filter(r => r.amazonPrice).length;
            const total = updatedResults.length;
            console.log(`\n📊 SUMMARY:`);
            console.log(`Total songs: ${total}`);
            console.log(`Found on Amazon: ${found} (${(found/total*100).toFixed(1)}%)`);
            console.log(`Not found: ${total - found} (${((total-found)/total*100).toFixed(1)}%)`);
            
            await checker.close();
            resolve();
          })
          .on('error', reject);
      });
      
    } else {
      // Single search - check if it's artist/title or just search term
      let artist, title, searchTerm;
      
      if (args.length >= 2 && !args.join(' ').includes(',')) {
        // Assume first arg is artist, rest is title
        artist = args[0];
        title = args.slice(1).join(' ');
      } else {
        // Just a search term
        searchTerm = args.join(' ');
      }
      
      console.log(`🔍 Testing aggressive search for: ${artist && title ? `${artist} - ${title}` : searchTerm}`);
      
      const result = await checker.checkAmazon(artist, title, searchTerm);
      
      if (result.length > 0) {
        console.log(`✅ Found: "${result[0].title}" - ${result[0].price} (${(result[0].relevanceScore * 100).toFixed(1)}% relevance)`);
      } else {
        console.log(`❌ Not found after aggressive search`);
      }
    }
    
  } catch (error) {
    console.error('Error:', error.message);
  } finally {
    await checker.close();
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch(console.error);
}

export { PriceChecker };