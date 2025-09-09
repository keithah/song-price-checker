import { firefox } from 'playwright';
import csv from 'csv-parser';
import createCsvWriter from 'csv-writer';
import fs from 'fs';
import path from 'path';

class PriceChecker {
  constructor() {
    this.browser = null;
    this.contextPool = [];
    this.maxContexts = 8;
  }

  async init() {
    this.browser = await firefox.launch({
      executablePath: '/Applications/Camoufox.app/Contents/MacOS/camoufox',
      headless: true,
      firefoxUserPrefs: {
        'dom.webdriver.enabled': false,
        'useAutomationExtension': false,
        'general.platform.override': 'MacIntel',
        'general.useragent.override': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:109.0) Gecko/20100101 Firefox/109.0'
      }
    });
    
    // Pre-create a pool of browser contexts
    for (let i = 0; i < this.maxContexts; i++) {
      const context = await this.browser.newContext({
        userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:109.0) Gecko/20100101 Firefox/109.0'
      });
      this.contextPool.push({ context, inUse: false });
    }
  }

  async getContext() {
    // Find an available context from the pool
    let availableContext = this.contextPool.find(ctx => !ctx.inUse);
    
    if (!availableContext) {
      // If no context available, create a new temporary one
      const context = await this.browser.newContext({
        userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:109.0) Gecko/20100101 Firefox/109.0'
      });
      return { context, temporary: true };
    }
    
    availableContext.inUse = true;
    return availableContext;
  }

  async releaseContext(contextWrapper) {
    if (contextWrapper.temporary) {
      // Close temporary contexts immediately
      await contextWrapper.context.close();
    } else {
      // Mark pooled context as available and clear its pages
      const pages = contextWrapper.context.pages();
      for (const page of pages) {
        await page.close();
      }
      contextWrapper.inUse = false;
    }
  }

  async checkBandcamp(searchTerm) {
    const contextWrapper = await this.getContext();
    const page = await contextWrapper.context.newPage();

    try {
      const searchUrl = `https://bandcamp.com/search?q=${encodeURIComponent(searchTerm)}`;
      console.log(`🎵 Searching Bandcamp: ${searchUrl}`);
      
      await page.goto(searchUrl, { waitUntil: 'networkidle' });
      await page.waitForTimeout(500);

      // Get all search results and filter for original tracks
      const allResults = await page.$$eval('.searchresult', (elements, searchTerm) => {
        return elements.map(el => {
          const titleEl = el.querySelector('.heading a');
          const artistEl = el.querySelector('.subhead');
          // Look for price in buy button: "Buy Track $1 USD"
          let price = 'Price not found';
          
          const buyButton = el.querySelector('.purchase-btn, .view-purchase-options-btn');
          if (buyButton) {
            const buttonText = buyButton.textContent?.trim();
            const priceMatch = buttonText?.match(/\$\d+(\.\d{2})?\s*USD/i);
            if (priceMatch) {
              price = priceMatch[0];
            }
          }
          
          // Fallback to other price selectors
          if (price === 'Price not found') {
            const priceEl = el.querySelector('.price');
            if (priceEl) {
              const priceText = priceEl.textContent?.trim();
              if (priceText && priceText !== '') {
                price = priceText;
              }
            }
          }
          
          // Check for free downloads
          const freeEl = el.querySelector('.price-override');
          if (freeEl && freeEl.textContent?.toLowerCase().includes('free')) {
            price = 'Free';
          }
          
          const title = titleEl?.textContent?.trim() || '';
          const artist = artistEl?.textContent?.trim() || '';
          const url = titleEl?.href || '';
          
          // Check if this is a remix/cover (case insensitive)
          const isRemix = title.toLowerCase().includes('remix') || 
                         title.toLowerCase().includes('cover') || 
                         title.toLowerCase().includes('rmx') ||
                         title.toLowerCase().includes('edit') ||
                         title.toLowerCase().includes('bootleg') ||
                         artist.toLowerCase().includes('cover');
          
          return {
            title,
            artist,
            price,
            url,
            isRemix,
            // Score for ranking - prefer exact artist matches and non-remixes
            score: (() => {
              let score = 0;
              const searchLower = searchTerm.toLowerCase();
              const titleLower = title.toLowerCase();
              const artistLower = artist.toLowerCase();
              
              const searchWords = searchLower.split(' ');
              
              if (searchWords.some(word => artistLower.includes(word))) {
                score += 10;
              }
              
              if (searchWords.some(word => titleLower.includes(word))) {
                score += 5;
              }
              
              if (isRemix) {
                score -= 20;
              }
              
              if (!artist.toLowerCase().includes('by ') && !artist.toLowerCase().includes('from ')) {
                score += 3;
              }
              
              return score;
            })()
          };
        }).filter(track => track.title);
      }, searchTerm);

      // Filter out remixes unless specifically requested
      const includeRemixes = searchTerm.toLowerCase().includes('remix') || 
                            searchTerm.toLowerCase().includes('cover') || 
                            searchTerm.toLowerCase().includes('rmx');
      
      let filteredTracks = includeRemixes ? allResults : allResults.filter(track => !track.isRemix);
      
      // If no original tracks found, show a few remixes but mention they're remixes
      if (filteredTracks.length === 0 && !includeRemixes && allResults.length > 0) {
        console.log('⚠️ No original tracks found, showing remixes/covers:');
        filteredTracks = allResults.slice(0, 3);
      }
      
      // Sort by relevance score
      const tracks = filteredTracks.sort((a, b) => b.score - a.score);

      await this.releaseContext(contextWrapper);

      if (tracks.length > 0) {
        const resultType = includeRemixes ? 'results' : 'original tracks';
        console.log(`\n✅ Found ${tracks.length} ${resultType} on Bandcamp:`);
        tracks.slice(0, 3).forEach((track, i) => {
          const remixLabel = track.isRemix ? ' [REMIX/COVER]' : '';
          console.log(`${i + 1}. "${track.title}" by ${track.artist}${remixLabel}`);
          console.log(`   Price: ${track.price}`);
          console.log(`   URL: ${track.url}`);
          console.log('');
        });
        return tracks;
      } else {
        console.log('❌ No results found on Bandcamp');
        return [];
      }
    } catch (error) {
      console.error('Error checking Bandcamp:', error.message);
      await this.releaseContext(contextWrapper);
      return [];
    }
  }


  async checkAmazon(searchTerm) {
    const contextWrapper = await this.getContext();
    const page = await contextWrapper.context.newPage();

    try {
      const searchUrl = `https://www.amazon.com/s?k=${encodeURIComponent(searchTerm + ' mp3')}&i=aps`;
      console.log(`🛒 Searching Amazon: ${searchUrl}`);
      
      await page.goto(searchUrl, { waitUntil: 'domcontentloaded', timeout: 20000 });
      await page.waitForTimeout(1000);

      const amazonPrice = await page.evaluate((searchTerm) => {
        // Look through search results for the song
        const results = document.querySelectorAll('[data-component-type="s-search-result"]');
        const foundPrices = [];
        const matchingResults = [];
        
        for (let result of results) {
          const titleText = result.querySelector('h2')?.textContent?.toLowerCase() || '';
          
          // Check if this result matches our search
          const searchWords = searchTerm.toLowerCase().split(' ');
          const matchesSearch = searchWords.some(word => titleText.includes(word));
          
          if (matchesSearch) {
            matchingResults.push({
              title: titleText,
              element: result
            });
            
            // Look for prices in this result
            const allInResult = result.querySelectorAll('*');
            for (let el of allInResult) {
              const text = el.textContent?.trim() || '';
              const priceMatch = text.match(/\$\d+\.\d{2}/);
              if (priceMatch) {
                foundPrices.push(priceMatch[0]);
              }
            }
          }
        }
        
        // Return the first single-track price found
        const trackPrices = foundPrices.filter(p => {
          const price = parseFloat(p.replace('$', ''));
          return price > 0.99 && price < 3;
        });
        
        if (trackPrices.length > 0) {
          return {
            price: trackPrices[0],
            results: matchingResults.length
          };
        }
        
        if (foundPrices.length > 0) {
          return {
            price: foundPrices[0],
            results: matchingResults.length
          };
        }
        
        return {
          price: null,
          results: matchingResults.length
        };
      }, searchTerm);

      await this.releaseContext(contextWrapper);

      if (amazonPrice.results > 0) {
        console.log(`\n✅ Found ${amazonPrice.results} results on Amazon:`);
        console.log(`1. "${searchTerm}"`);
        console.log(`   Price: ${amazonPrice.price || 'Price not found'}`);
        console.log('');
        return amazonPrice.price ? [{ title: searchTerm, price: amazonPrice.price, url: searchUrl }] : [];
      } else {
        console.log('❌ No results found on Amazon');
        return [];
      }
    } catch (error) {
      console.error('Error checking Amazon:', error.message);
      await this.releaseContext(contextWrapper);
      return [];
    }
  }

  async getBandcampTrackPrice(trackUrl) {
    const contextWrapper = await this.getContext();
    const page = await contextWrapper.context.newPage();

    try {
      await page.goto(trackUrl, { waitUntil: 'networkidle', timeout: 15000 });
      await page.waitForTimeout(750);

      const price = await page.evaluate(() => {
        // Look for the buy button with price
        const allElements = document.querySelectorAll('*');
        for (let el of allElements) {
          if (el.offsetWidth === 0 || el.offsetHeight === 0) continue;
          
          const text = el.textContent?.trim() || '';
          // Look for "$X USD" pattern
          if (text.match(/\$\d+(\.\d{2})?\s*USD/i)) {
            return text.match(/\$\d+(\.\d{2})?/)[0]; // Extract just $X.XX part
          }
          // Look for just "$X" 
          if (text.match(/^\$\d+(\.\d{2})?$/)) {
            return text.match(/^\$\d+(\.\d{2})?$/)[0];
          }
        }
        return null;
      });

      await this.releaseContext(contextWrapper);
      return price;
    } catch (error) {
      console.log(`❌ Error getting track price from ${trackUrl}: ${error.message}`);
      await this.releaseContext(contextWrapper);
      return null;
    }
  }

  async checkBandcampAlbum(artist) {
    const contextWrapper = await this.getContext();
    const page = await contextWrapper.context.newPage();

    try {
      const searchUrl = `https://bandcamp.com/search?q=${encodeURIComponent(artist)}&item_type=a`;
      console.log(`🎵 Searching Bandcamp Albums: ${searchUrl}`);
      
      await page.goto(searchUrl, { waitUntil: 'networkidle' });
      await page.waitForTimeout(500);

      const albumResults = await page.$$eval('.searchresult', (elements, artist) => {
        return elements.map(el => {
          const titleEl = el.querySelector('.heading a');
          const artistEl = el.querySelector('.subhead');
          
          let price = 'Price not found';
          const buyButton = el.querySelector('.purchase-btn, .view-purchase-options-btn');
          if (buyButton) {
            const buttonText = buyButton.textContent?.trim();
            const priceMatch = buttonText?.match(/\$\d+(\.\d{2})?\s*USD/i);
            if (priceMatch) {
              price = priceMatch[0];
            }
          }
          
          if (price === 'Price not found') {
            const priceEl = el.querySelector('.price');
            if (priceEl) {
              const priceText = priceEl.textContent?.trim();
              if (priceText && priceText !== '') {
                price = priceText;
              }
            }
          }
          
          const freeEl = el.querySelector('.price-override');
          if (freeEl && freeEl.textContent?.toLowerCase().includes('free')) {
            price = 'Free';
          }
          
          const title = titleEl?.textContent?.trim() || '';
          const albumArtist = artistEl?.textContent?.trim() || '';
          const url = titleEl?.href || '';
          
          // Score albums by artist match
          let score = 0;
          const artistLower = artist.toLowerCase();
          const albumArtistLower = albumArtist.toLowerCase();
          
          if (albumArtistLower.includes(artistLower) || artistLower.includes(albumArtistLower)) {
            score += 10;
          }
          
          return {
            title,
            artist: albumArtist,
            price,
            url,
            score,
            type: 'album'
          };
        }).filter(album => album.title);
      }, artist);

      await this.releaseContext(contextWrapper);

      if (albumResults.length > 0) {
        const sortedAlbums = albumResults.sort((a, b) => b.score - a.score);
        console.log(`\n✅ Found ${sortedAlbums.length} albums on Bandcamp:`);
        sortedAlbums.slice(0, 3).forEach((album, i) => {
          console.log(`${i + 1}. "${album.title}" by ${album.artist}`);
          console.log(`   Price: ${album.price}`);
          console.log(`   URL: ${album.url}`);
          console.log('');
        });
        return sortedAlbums;
      } else {
        console.log('❌ No albums found on Bandcamp');
        return [];
      }
    } catch (error) {
      console.error('Error checking Bandcamp albums:', error.message);
      await this.releaseContext(contextWrapper);
      return [];
    }
  }

  async checkAmazonAlbum(artist) {
    const contextWrapper = await this.getContext();
    const page = await contextWrapper.context.newPage();

    try {
      const searchUrl = `https://www.amazon.com/s?k=${encodeURIComponent(artist + ' album mp3')}&i=digital-music`;
      console.log(`🛒 Searching Amazon Albums: ${searchUrl}`);
      
      await page.goto(searchUrl, { waitUntil: 'domcontentloaded', timeout: 20000 });
      await page.waitForTimeout(1000);

      const amazonAlbums = await page.evaluate((artist) => {
        const results = document.querySelectorAll('[data-component-type="s-search-result"]');
        const foundAlbums = [];
        
        for (let result of results) {
          const titleText = result.querySelector('h2')?.textContent?.trim() || '';
          
          // Look for album-like results
          if (titleText.toLowerCase().includes('album') || 
              titleText.toLowerCase().includes(artist.toLowerCase())) {
            
            // Look for prices in this result
            const allInResult = result.querySelectorAll('*');
            let albumPrice = null;
            for (let el of allInResult) {
              const text = el.textContent?.trim() || '';
              const priceMatch = text.match(/\$\d+\.\d{2}/);
              if (priceMatch) {
                const price = parseFloat(priceMatch[0].replace('$', ''));
                // Album prices are typically higher than single track prices
                if (price > 3) {
                  albumPrice = priceMatch[0];
                  break;
                }
              }
            }
            
            if (albumPrice) {
              foundAlbums.push({
                title: titleText,
                price: albumPrice,
                url: window.location.href,
                type: 'album'
              });
            }
          }
        }
        
        return foundAlbums;
      }, artist);

      await this.releaseContext(contextWrapper);

      if (amazonAlbums.length > 0) {
        console.log(`\n✅ Found ${amazonAlbums.length} albums on Amazon:`);
        amazonAlbums.slice(0, 3).forEach((album, i) => {
          console.log(`${i + 1}. "${album.title}"`);
          console.log(`   Price: ${album.price}`);
          console.log('');
        });
        return amazonAlbums;
      } else {
        console.log('❌ No albums found on Amazon');
        return [];
      }
    } catch (error) {
      console.error('Error checking Amazon albums:', error.message);
      await this.releaseContext(contextWrapper);
      return [];
    }
  }

  async getBandcampAlbumPrice(albumUrl) {
    const contextWrapper = await this.getContext();
    const page = await contextWrapper.context.newPage();

    try {
      await page.goto(albumUrl, { waitUntil: 'networkidle', timeout: 15000 });
      await page.waitForTimeout(750);

      const albumInfo = await page.evaluate(() => {
        // Look for album pricing
        const allElements = document.querySelectorAll('*');
        let albumPrice = null;
        let trackCount = 0;
        
        for (let el of allElements) {
          if (el.offsetWidth === 0 || el.offsetHeight === 0) continue;
          
          const text = el.textContent?.trim() || '';
          // Look for album "$X USD" pattern
          if (text.match(/\$\d+(\.\d{2})?\s*USD/i)) {
            albumPrice = text.match(/\$\d+(\.\d{2})?/)[0];
          }
        }
        
        // Count tracks on the album
        const trackElements = document.querySelectorAll('.track_row_view');
        trackCount = trackElements.length;
        
        return {
          price: albumPrice,
          trackCount: trackCount
        };
      });

      await this.releaseContext(contextWrapper);
      return albumInfo;
    } catch (error) {
      console.log(`❌ Error getting album info from ${albumUrl}: ${error.message}`);
      await this.releaseContext(contextWrapper);
      return null;
    }
  }

  async close() {
    // Close all contexts in the pool
    for (const contextWrapper of this.contextPool) {
      try {
        await contextWrapper.context.close();
      } catch (error) {
        console.log('Error closing context:', error.message);
      }
    }
    
    if (this.browser) {
      await this.browser.close();
    }
  }
}

async function processCsv(csvPath, platform, stationName = null) {
  console.log(`📄 Processing CSV: ${csvPath}`);
  if (stationName) {
    console.log(`🎫 Filtering by station: ${stationName}`);
  }
  
  const results = [];
  const rawLines = [];

  // Read CSV as raw lines first
  return new Promise((resolve, reject) => {
    const fileContent = fs.readFileSync(csvPath, 'utf8');
    const lines = fileContent.split('\n').filter(line => line.trim());
    
    if (lines.length < 2) {
      console.log('❌ CSV needs at least 2 lines (header + data)');
      reject(new Error('Insufficient CSV data'));
      return;
    }
    
    console.log(`📊 Found ${lines.length} total lines in CSV`);
    console.log(`📋 Using headers: "${lines[0]}"`);
    
    // For this CSV format, use first line as headers
    const headerLine = lines[0];
    const dataLines = lines.slice(1);
    
    console.log(`🎵 Processing ${dataLines.length} songs...`);
    
    // Parse headers
    const headers = headerLine.split(',').map(h => h.trim());
    console.log(`🏷️ Headers found: ${headers.join(', ')}`);
    
    // Parse data rows
    let csvData = dataLines.map(line => {
      const values = line.split(',').map(v => v.trim());
      const row = {};
      headers.forEach((header, index) => {
        row[header] = values[index] || '';
      });
      return row;
    });

    // Filter by station if specified
    if (stationName) {
      const originalCount = csvData.length;
      let filteredData = csvData.filter(row => {
        const stationCol = row.station_name || row['station name'] || row.Station || row.STATION || '';
        return stationCol.toString().toLowerCase().includes(stationName.toLowerCase());
      });
      csvData = filteredData;
      console.log(`🎫 Station filter applied: ${originalCount} -> ${csvData.length} tracks (${csvData.length} tracks for station "${stationName}")`);
      
      if (csvData.length === 0) {
        console.log(`❌ No tracks found for station "${stationName}"`);
        console.log('Available stations in this dataset:');
        const stations = [...new Set(lines.slice(1).map(line => {
          const values = line.split(',');
          return values[0] || 'Unknown';
        }))];
        stations.forEach(station => console.log(`  - ${station}`));
        process.exit(1);
      }
    }

    processRows(csvData, platform, resolve, reject);
  });

  async function processSingleRow(row, rowIndex, platform) {
    // Create fresh browser instance for each search to avoid context corruption
    const checker = new PriceChecker();
    await checker.init();
    
    try {
      const artist = row.artist || row.Artist || row.ARTIST || '';
      const song = row.song || row.Song || row.SONG || row.title || row.Title || row.TITLE || '';
      
      console.log(`\n📋 Row ${rowIndex + 1} data:`, row);
      
      if (!artist || !song) {
        console.log(`⚠️ Row ${rowIndex + 1}: Missing artist ("${artist}") or song ("${song}") data`);
        return {
          ...row,
          artist: artist || 'N/A',
          song: song || 'N/A',
          searchTerm: 'N/A',
          bandcampPrice: null,
          amazonPrice: null,
          bandcampUrl: null,
          amazonUrl: null,
          error: 'Missing artist or song data'
        };
      }

      // Clean up search term by removing common suffixes that reduce match rates
      const cleanSong = song.replace(/\s*\([^)]*\)\s*$/g, '').trim(); // Remove trailing (...)
      const cleanArtist = artist.replace(/\s*\([^)]*\)\s*$/g, '').trim();
      const searchTerm = `${cleanArtist} ${cleanSong}`;
      console.log(`🔍 Searching: "${searchTerm}" (cleaned from "${artist} ${song}")`);
      
      let bandcampPrice = null;
      let amazonPrice = null;
      let bandcampUrl = null;
      let amazonUrl = null;
      
      try {
        if (platform === '--bandcamp' || platform === '--both') {
          const bcResults = await checker.checkBandcamp(searchTerm);
          if (bcResults.length > 0) {
            bandcampUrl = bcResults[0].url;
            // If we found results but no price from search, try the first track's individual page
            if (bcResults[0].price && bcResults[0].price !== 'Price not found') {
              bandcampPrice = bcResults[0].price;
            } else if (bcResults[0].url) {
              console.log(`🔍 Checking individual Bandcamp page for pricing...`);
              const individualPrice = await checker.getBandcampTrackPrice(bcResults[0].url);
              if (individualPrice) {
                bandcampPrice = individualPrice;
              }
            }
          }
        }
        
        if (platform === '--amazon' || platform === '--both') {
          const amzResults = await checker.checkAmazon(searchTerm);
          if (amzResults.length > 0 && amzResults[0].price && amzResults[0].price !== 'Price not found') {
            amazonPrice = amzResults[0].price;
            amazonUrl = amzResults[0].url;
          }
        }
      } catch (error) {
        console.log(`❌ Error searching "${searchTerm}": ${error.message}`);
      }
      
      // Normalize prices (remove USD, extra whitespace, etc.)
      if (bandcampPrice) {
        bandcampPrice = bandcampPrice.replace(/\s*USD\s*/gi, '').replace(/\s+/g, ' ').trim();
      }
      if (amazonPrice) {
        amazonPrice = amazonPrice.replace(/\s*USD\s*/gi, '').replace(/\s+/g, ' ').trim();
      }
      
      console.log(`💰 Results: Bandcamp=${bandcampPrice || 'Not found'}, Amazon=${amazonPrice || 'Not found'}`);
      console.log(`🔗 URLs: Bandcamp=${bandcampUrl || 'N/A'}, Amazon=${amazonUrl || 'N/A'}`);
      
      return {
        ...row,
        artist,
        song,
        searchTerm,
        bandcampPrice,
        amazonPrice,
        bandcampUrl,
        amazonUrl
      };
    } finally {
      await checker.close();
    }
  }

  async function processRows(csvData, platform, resolve, reject) {
    try {
      // Process all entries from CSV
      console.log(`🎵 Processing all ${csvData.length} songs in batches of 12...`);
      
      const batchSize = 50;
      const batches = [];
      
      // Split data into batches of 5
      for (let i = 0; i < csvData.length; i += batchSize) {
        batches.push(csvData.slice(i, i + batchSize));
      }
      
      console.log(`📦 Created ${batches.length} batches of up to ${batchSize} songs each`);
      
      // Track unique artists and their track counts for album searching
      const artistTrackCounts = {};
      csvData.forEach(row => {
        const artist = row.artist || row.Artist || row.ARTIST || '';
        if (artist) {
          const cleanArtist = artist.trim();
          artistTrackCounts[cleanArtist] = (artistTrackCounts[cleanArtist] || 0) + 1;
        }
      });
      
      // Only search albums for artists with 3+ tracks (more likely to benefit from album pricing)
      const artistsForAlbumSearch = Object.keys(artistTrackCounts).filter(artist => artistTrackCounts[artist] >= 3);
      
      console.log(`🎤 Found ${Object.keys(artistTrackCounts).length} unique artists, ${artistsForAlbumSearch.length} with 3+ tracks for album checking`);
      
      // Start album search early if we have enough artists
      let albumSearchPromise = null;
      let albumResults = [];
      
      // Start album search after processing 60% of tracks (when we have good artist data)
      const albumSearchThreshold = Math.ceil(batches.length * 0.6);
      
      for (let batchIndex = 0; batchIndex < batches.length; batchIndex++) {
        const batch = batches[batchIndex];
        console.log(`\n🔄 Processing batch ${batchIndex + 1}/${batches.length} (${batch.length} songs)...`);
        
        // Process all songs in current batch in parallel
        const batchPromises = batch.map((row, indexInBatch) => {
          const globalIndex = batchIndex * batchSize + indexInBatch;
          return processSingleRow(row, globalIndex, platform);
        });
        
        // Wait for all songs in current batch to complete
        const batchResults = await Promise.all(batchPromises);
        results.push(...batchResults);
        
        console.log(`✅ Completed batch ${batchIndex + 1}/${batches.length} (${batchResults.length} songs processed)`);
        
        // Save progress checkpoint every 10 batches for large datasets
        if ((batchIndex + 1) % 10 === 0 || batchIndex === batches.length - 1) {
          const checkpointFile = `checkpoint_${batchIndex + 1}_of_${batches.length}.csv`;
          console.log(`💾 Saving checkpoint: ${checkpointFile} (${results.length} tracks processed)`);
        }
        
        // Start album search in parallel after processing enough tracks
        if (batchIndex === albumSearchThreshold && artistsForAlbumSearch.length > 0 && !albumSearchPromise) {
          console.log(`\n🚀 Starting album search in parallel for ${artistsForAlbumSearch.length} artists...`);
          
          albumSearchPromise = (async () => {
            const albumResultsTemp = [];
            const artistArray = artistsForAlbumSearch;
            const albumBatchSize = 8;
            
            for (let i = 0; i < artistArray.length; i += albumBatchSize) {
              const artistBatch = artistArray.slice(i, i + albumBatchSize);
              console.log(`\n🔄 Album search batch ${Math.floor(i/albumBatchSize) + 1}/${Math.ceil(artistArray.length/albumBatchSize)} (${artistBatch.length} artists)...`);
              
              const albumPromises = artistBatch.map(async (artist) => {
                const checker = new PriceChecker();
                await checker.init();
                
                try {
                  let bandcampAlbums = [];
                  let amazonAlbums = [];
                  
                  if (platform === '--bandcamp' || platform === '--both') {
                    bandcampAlbums = await checker.checkBandcampAlbum(artist);
                    
                    // Get detailed album info for the first result
                    if (bandcampAlbums.length > 0 && bandcampAlbums[0].url) {
                      const albumInfo = await checker.getBandcampAlbumPrice(bandcampAlbums[0].url);
                      if (albumInfo) {
                        bandcampAlbums[0].detailedPrice = albumInfo.price;
                        bandcampAlbums[0].trackCount = albumInfo.trackCount;
                      }
                    }
                  }
                  
                  if (platform === '--amazon' || platform === '--both') {
                    amazonAlbums = await checker.checkAmazonAlbum(artist);
                  }
                  
                  return {
                    artist: artist,
                    bandcampAlbums: bandcampAlbums,
                    amazonAlbums: amazonAlbums
                  };
                } finally {
                  await checker.close();
                }
              });
              
              const batchAlbumResults = await Promise.all(albumPromises);
              albumResultsTemp.push(...batchAlbumResults);
              
              // Add delay between album batches
              if (i + albumBatchSize < artistArray.length) {
                // Removed album batch delay for speed
              }
            }
            
            return albumResultsTemp;
          })();
        }
        
        // Add delay between batches to be respectful to servers
        // Removed inter-batch delay for maximum speed
      }
      
      // Wait for album search to complete if it was started
      if (albumSearchPromise) {
        console.log(`\n⏳ Waiting for album search to complete...`);
        albumResults = await albumSearchPromise;
        console.log(`✅ Album search completed for ${albumResults.length} artists`);
      } else if (artistsForAlbumSearch.length > 0) {
        // If album search wasn't started in parallel, do it now
        console.log(`\n🎼 Searching for albums from ${artistsForAlbumSearch.length} artists (skipping ${Object.keys(artistTrackCounts).length - artistsForAlbumSearch.length} artists with <3 tracks)...`);
        
        const artistArray = artistsForAlbumSearch;
        const albumBatchSize = 8;
        
        for (let i = 0; i < artistArray.length; i += albumBatchSize) {
          const artistBatch = artistArray.slice(i, i + albumBatchSize);
          console.log(`\n🔄 Album search batch ${Math.floor(i/albumBatchSize) + 1}/${Math.ceil(artistArray.length/albumBatchSize)} (${artistBatch.length} artists)...`);
          
          const albumPromises = artistBatch.map(async (artist) => {
            const checker = new PriceChecker();
            await checker.init();
            
            try {
              let bandcampAlbums = [];
              let amazonAlbums = [];
              
              if (platform === '--bandcamp' || platform === '--both') {
                bandcampAlbums = await checker.checkBandcampAlbum(artist);
                
                // Get detailed album info for the first result
                if (bandcampAlbums.length > 0 && bandcampAlbums[0].url) {
                  const albumInfo = await checker.getBandcampAlbumPrice(bandcampAlbums[0].url);
                  if (albumInfo) {
                    bandcampAlbums[0].detailedPrice = albumInfo.price;
                    bandcampAlbums[0].trackCount = albumInfo.trackCount;
                  }
                }
              }
              
              if (platform === '--amazon' || platform === '--both') {
                amazonAlbums = await checker.checkAmazonAlbum(artist);
              }
              
              return {
                artist: artist,
                bandcampAlbums: bandcampAlbums,
                amazonAlbums: amazonAlbums
              };
            } finally {
              await checker.close();
            }
          });
          
          const batchAlbumResults = await Promise.all(albumPromises);
          albumResults.push(...batchAlbumResults);
          
          // Add delay between album batches
          if (i + albumBatchSize < artistArray.length) {
            // Removed album batch delay for speed
          }
        }
      }
      
      resolve({ trackResults: results, albumResults: albumResults });
    } catch (error) {
      reject(error);
    }
  }
}

async function createOutputCsv(trackResults, originalCsvPath) {
  const outputPath = originalCsvPath.replace('.csv', '_with_pricing.csv');
  
  // Get all unique keys from the results
  const allKeys = new Set();
  trackResults.forEach(row => {
    Object.keys(row).forEach(key => allKeys.add(key));
  });
  
  const csvWriter = createCsvWriter.createObjectCsvWriter({
    path: outputPath,
    header: Array.from(allKeys).map(key => ({ id: key, title: key }))
  });
  
  await csvWriter.writeRecords(trackResults);
  console.log(`\n💾 Track results saved to: ${outputPath}`);
  return outputPath;
}

async function createAlbumOutputCsv(albumResults, originalCsvPath) {
  const outputPath = originalCsvPath.replace('.csv', '_albums.csv');
  
  const albumRows = [];
  albumResults.forEach(artistResult => {
    // Add Bandcamp albums
    if (artistResult.bandcampAlbums && artistResult.bandcampAlbums.length > 0) {
      artistResult.bandcampAlbums.forEach(album => {
        albumRows.push({
          artist: artistResult.artist,
          albumTitle: album.title,
          platform: 'Bandcamp',
          price: album.detailedPrice || album.price,
          trackCount: album.trackCount || 'Unknown',
          url: album.url
        });
      });
    }
    
    // Add Amazon albums  
    if (artistResult.amazonAlbums && artistResult.amazonAlbums.length > 0) {
      artistResult.amazonAlbums.forEach(album => {
        albumRows.push({
          artist: artistResult.artist,
          albumTitle: album.title,
          platform: 'Amazon',
          price: album.price,
          trackCount: 'Unknown',
          url: album.url
        });
      });
    }
  });
  
  if (albumRows.length > 0) {
    const csvWriter = createCsvWriter.createObjectCsvWriter({
      path: outputPath,
      header: [
        { id: 'artist', title: 'artist' },
        { id: 'albumTitle', title: 'albumTitle' },
        { id: 'platform', title: 'platform' },
        { id: 'price', title: 'price' },
        { id: 'trackCount', title: 'trackCount' },
        { id: 'url', title: 'url' }
      ]
    });
    
    await csvWriter.writeRecords(albumRows);
    console.log(`\n💿 Album results saved to: ${outputPath}`);
    return outputPath;
  }
  
  return null;
}

async function createOptimizationSummary(trackResults, albumResults, originalCsvPath) {
  const outputPath = originalCsvPath.replace('.csv', '_optimization_summary.csv');
  
  // Group tracks by artist
  const tracksByArtist = {};
  trackResults.forEach(track => {
    const artist = track.artist || 'Unknown';
    if (!tracksByArtist[artist]) {
      tracksByArtist[artist] = [];
    }
    tracksByArtist[artist].push(track);
  });
  
  const recommendations = [];
  
  // Analyze each artist
  Object.keys(tracksByArtist).forEach(artist => {
    const tracks = tracksByArtist[artist];
    const artistAlbums = albumResults.find(a => a.artist === artist);
    
    // Calculate individual track costs
    let bandcampTrackTotal = 0;
    let amazonTrackTotal = 0;
    let bandcampTrackCount = 0;
    let amazonTrackCount = 0;
    
    tracks.forEach(track => {
      if (track.bandcampPrice) {
        const price = parseFloat(track.bandcampPrice.replace('$', '').replace(/[^0-9.]/g, ''));
        if (!isNaN(price)) {
          bandcampTrackTotal += price;
          bandcampTrackCount++;
        }
      }
      if (track.amazonPrice) {
        const price = parseFloat(track.amazonPrice.replace('$', '').replace(/[^0-9.]/g, ''));
        if (!isNaN(price)) {
          amazonTrackTotal += price;
          amazonTrackCount++;
        }
      }
    });
    
    // Find best album options
    let bestBandcampAlbum = null;
    let bestAmazonAlbum = null;
    
    if (artistAlbums) {
      if (artistAlbums.bandcampAlbums && artistAlbums.bandcampAlbums.length > 0) {
        const album = artistAlbums.bandcampAlbums[0];
        if (album.detailedPrice || album.price) {
          const albumPrice = parseFloat((album.detailedPrice || album.price).replace('$', '').replace(/[^0-9.]/g, ''));
          if (!isNaN(albumPrice)) {
            bestBandcampAlbum = { ...album, numericPrice: albumPrice };
          }
        }
      }
      
      if (artistAlbums.amazonAlbums && artistAlbums.amazonAlbums.length > 0) {
        const album = artistAlbums.amazonAlbums[0];
        if (album.price) {
          const albumPrice = parseFloat(album.price.replace('$', '').replace(/[^0-9.]/g, ''));
          if (!isNaN(albumPrice)) {
            bestAmazonAlbum = { ...album, numericPrice: albumPrice };
          }
        }
      }
    }
    
    // Determine recommendations
    let bandcampRecommendation = 'Buy Individual Tracks';
    let amazonRecommendation = 'Buy Individual Tracks';
    let bandcampSavings = 0;
    let amazonSavings = 0;
    let bandcampPurchaseUrl = '';
    let amazonPurchaseUrl = '';
    
    if (bestBandcampAlbum && bandcampTrackCount > 0) {
      bandcampSavings = bandcampTrackTotal - bestBandcampAlbum.numericPrice;
      if (bandcampSavings > 0) {
        bandcampRecommendation = 'Buy Album';
        bandcampPurchaseUrl = bestBandcampAlbum.url;
      }
    }
    
    if (bestAmazonAlbum && amazonTrackCount > 0) {
      amazonSavings = amazonTrackTotal - bestAmazonAlbum.numericPrice;
      if (amazonSavings > 0) {
        amazonRecommendation = 'Buy Album';
        amazonPurchaseUrl = bestAmazonAlbum.url;
      }
    }
    
    recommendations.push({
      artist: artist,
      tracksWanted: tracks.length,
      bandcampTracksAvailable: bandcampTrackCount,
      bandcampTrackTotal: `$${bandcampTrackTotal.toFixed(2)}`,
      bandcampAlbumPrice: bestBandcampAlbum ? `$${bestBandcampAlbum.numericPrice.toFixed(2)}` : 'N/A',
      bandcampRecommendation: bandcampRecommendation,
      bandcampSavings: bandcampSavings > 0 ? `$${bandcampSavings.toFixed(2)}` : '$0.00',
      bandcampPurchaseUrl: bandcampPurchaseUrl,
      amazonTracksAvailable: amazonTrackCount,
      amazonTrackTotal: `$${amazonTrackTotal.toFixed(2)}`,
      amazonAlbumPrice: bestAmazonAlbum ? `$${bestAmazonAlbum.numericPrice.toFixed(2)}` : 'N/A',
      amazonRecommendation: amazonRecommendation,
      amazonSavings: amazonSavings > 0 ? `$${amazonSavings.toFixed(2)}` : '$0.00',
      amazonPurchaseUrl: amazonPurchaseUrl
    });
  });
  
  if (recommendations.length > 0) {
    const csvWriter = createCsvWriter.createObjectCsvWriter({
      path: outputPath,
      header: [
        { id: 'artist', title: 'artist' },
        { id: 'tracksWanted', title: 'tracksWanted' },
        { id: 'bandcampTracksAvailable', title: 'bandcampTracksAvailable' },
        { id: 'bandcampTrackTotal', title: 'bandcampTrackTotal' },
        { id: 'bandcampAlbumPrice', title: 'bandcampAlbumPrice' },
        { id: 'bandcampRecommendation', title: 'bandcampRecommendation' },
        { id: 'bandcampSavings', title: 'bandcampSavings' },
        { id: 'bandcampPurchaseUrl', title: 'bandcampPurchaseUrl' },
        { id: 'amazonTracksAvailable', title: 'amazonTracksAvailable' },
        { id: 'amazonTrackTotal', title: 'amazonTrackTotal' },
        { id: 'amazonAlbumPrice', title: 'amazonAlbumPrice' },
        { id: 'amazonRecommendation', title: 'amazonRecommendation' },
        { id: 'amazonSavings', title: 'amazonSavings' },
        { id: 'amazonPurchaseUrl', title: 'amazonPurchaseUrl' }
      ]
    });
    
    await csvWriter.writeRecords(recommendations);
    console.log(`\n💡 Optimization summary saved to: ${outputPath}`);
    return outputPath;
  }
  
  return null;
}

async function main() {
  const args = process.argv.slice(2);
  const csvFlag = args.find(arg => arg.startsWith('--csv='));
  const stationFlag = args.find(arg => arg.startsWith('--station='));
  const platform = args.find(arg => arg.startsWith('--') && !arg.startsWith('--csv=') && !arg.startsWith('--station=')) || '--both';
  const searchTerm = args.find(arg => !arg.startsWith('--'));
  
  if (csvFlag) {
    // CSV processing mode
    const csvPath = csvFlag.split('=')[1];
    const stationName = stationFlag ? stationFlag.split('=')[1] : null;
    
    if (!csvPath || !fs.existsSync(csvPath)) {
      console.log('❌ CSV file not found or invalid path');
      console.log('Usage: node price-check.js --csv=path/to/file.csv [--station=station_name] [--bandcamp|--amazon|--both]');
      process.exit(1);
    }
    
    try {
      const { trackResults, albumResults } = await processCsv(csvPath, platform, stationName);
      
      // Create track results CSV
      await createOutputCsv(trackResults, csvPath);
      
      // Create album results CSV
      await createAlbumOutputCsv(albumResults, csvPath);
      
      // Create optimization summary CSV
      await createOptimizationSummary(trackResults, albumResults, csvPath);
      
      console.log('\n📊 Processing Summary:');
      console.log(`Total tracks processed: ${trackResults.length}`);
      console.log(`Bandcamp track prices found: ${trackResults.filter(r => r.bandcampPrice).length}`);
      console.log(`Amazon track prices found: ${trackResults.filter(r => r.amazonPrice).length}`);
      console.log(`Both platforms found: ${trackResults.filter(r => r.bandcampPrice && r.amazonPrice).length}`);
      console.log(`Artists with albums found: ${albumResults.filter(a => (a.bandcampAlbums && a.bandcampAlbums.length > 0) || (a.amazonAlbums && a.amazonAlbums.length > 0)).length}`);
      
    } catch (error) {
      console.error('Error processing CSV:', error.message);
      process.exit(1);
    }
  } else {
    // Single search mode
    if (!searchTerm) {
      console.log('Usage: node price-check.js [--bandcamp|--amazon|--both] "search term"');
      console.log('       node price-check.js --csv=path/to/file.csv [--station=station_name] [--bandcamp|--amazon|--both]');
      console.log('Examples:');
      console.log('  node price-check.js "modest mouse float on"  (checks both)');
      console.log('  node price-check.js --bandcamp "modest mouse float on"');
      console.log('  node price-check.js --amazon "modest mouse float on"');
      console.log('  node price-check.js --csv=songs.csv --both');
      console.log('  node price-check.js --csv=songs.csv --station="Holiday Jazz" --both');
      process.exit(1);
    }

    console.log(`🔍 Searching for: "${searchTerm}"`);
    
    const checker = new PriceChecker();
    
    try {
      await checker.init();
      
      let bandcampResults = [];
      let amazonResults = [];
      
      if (platform === '--bandcamp' || platform === '--both') {
        bandcampResults = await checker.checkBandcamp(searchTerm);
      }
      
      if (platform === '--amazon' || platform === '--both') {
        amazonResults = await checker.checkAmazon(searchTerm);
      }
      
      console.log('\n📋 Summary:');
      if (platform !== '--amazon') console.log(`Bandcamp: ${bandcampResults.length} results`);
      if (platform !== '--bandcamp') console.log(`Amazon: ${amazonResults.length} results`);
      
    } catch (error) {
      console.error('Error:', error.message);
    } finally {
      await checker.close();
    }
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch(console.error);
}

export { PriceChecker };