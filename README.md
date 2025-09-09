# Song Price Checker

A high-performance tool for checking song prices across Bandcamp and Amazon platforms. Processes large CSV datasets efficiently with parallel processing and smart caching.

## Features

🚀 **High Performance**
- Parallel processing with configurable batch sizes (up to 50 tracks simultaneously)
- Browser context pooling for efficient resource usage
- Smart timeouts and optimized delays
- Progress checkpointing every 10 batches

🎯 **Station-Based Processing**
- Filter by radio station for manageable chunks
- Process 20k+ tracks by station (2-hour chunks vs 20+ hours)
- Resume capability for interrupted runs

📊 **Comprehensive Results**
- Track pricing from both Bandcamp and Amazon
- Album pricing analysis with cost-benefit recommendations
- Detailed CSV output with optimization summaries
- Smart album filtering (only artists with 3+ tracks)

## Installation

```bash
npm install playwright csv-parser csv-writer
npx playwright install firefox
```

## Usage

### Single Track Search
```bash
node price-check.js "artist song title"
node price-check.js --bandcamp "modest mouse float on"
node price-check.js --amazon "radiohead creep"
```

### CSV Processing
```bash
# Process entire CSV
node price-check.js --csv=songs.csv --both

# Process by station (recommended for large datasets)
node price-check.js --csv=songs.csv --station="Country Hits" --both
node price-check.js --csv=songs.csv --station="Holiday Jazz" --bandcamp
```

## CSV Format

Your CSV should include these columns:
- `station_name` - Radio station name (for filtering)
- `artist` - Artist name
- `title` - Song title
- `isrc` - ISRC code (optional)

Example:
```csv
station_name,isrc,artist,title
Holiday Jazz,NULL,Dave Koz,Winter Wonderland
Country Hits,NULL,Taylor Swift,Love Story
```

## Performance

**Optimized for Large Datasets:**
- **100 tracks**: ~7 minutes
- **20k tracks**: 18-22 hours (full dataset)
- **Per station**: 30 minutes - 2 hours per station

**Station Processing Strategy:**
Instead of processing all 20k tracks at once, process by station:
- Country Hits: 2,040 tracks (~2 hours)
- Smooth Jazz: 1,349 tracks (~1.4 hours)  
- Poolside: 1,216 tracks (~1.2 hours)
- Holiday Jazz: 201 tracks (~13 minutes)

## Output Files

- `*_with_pricing.csv` - Individual track results
- `*_albums.csv` - Album search results  
- `*_optimization_summary.csv` - Cost-benefit analysis per artist

## Architecture

- **Browser**: Firefox/Camoufox for anti-detection
- **Parallel Processing**: 8 concurrent browser contexts
- **Batch Processing**: 50 tracks per batch
- **Smart Caching**: Context pooling and page reuse
- **Error Handling**: Robust retry logic and graceful failures

## Requirements

- Node.js 18+
- Firefox/Camoufox browser
- 8GB+ RAM recommended for large datasets

## License

MIT License