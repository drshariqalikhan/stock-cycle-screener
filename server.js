const express = require('express');
const axios = require('axios');
const path = require('path');
const app = express();

const PORT = process.env.PORT || 10000;

app.use(express.static(path.join(__dirname, 'public')));

// YAHOO FINANCE PROXY
app.get('/api/price/:ticker', async (req, res) => {
    try {
        const { ticker } = req.params;
        const cleanTicker = ticker.split('.')[0].toUpperCase();
        console.log(`[Backend] Fetching Yahoo: ${cleanTicker}`);
        
        const url = `https://query2.finance.yahoo.com/v8/finance/chart/${cleanTicker}?interval=1wk&range=15y`;
        const response = await axios.get(url, {
            headers: { 'User-Agent': 'Mozilla/5.0' },
            timeout: 8000
        });

        if (!response.data.chart?.result) throw new Error("No data found");
        res.json(response.data);
    } catch (error) {
        console.error(`[Yahoo Error] ${error.message}`);
        res.status(500).json({ error: "Failed to fetch stock data" });
    }
});

// ECONOMIC PROXY
// Series: Other Separations: Total Private, level in thousands, seasonally
// adjusted, monthly from 2000-12 (FRED id JTS1000OSL). FRED's fredgraph.csv
// now blocks server requests (Akamai 403), so fetch the same series from
// the BLS public API (its source) and emit the same CSV shape the frontend
// already parses. BLS unregistered queries are limited to 10 years and
// 25/day, so stitch 10-year chunks and cache for 12 hours.
const ECONOMIC_SERIES = 'JTS100000000000000OSL';
const ECONOMIC_CACHE_MS = 12 * 60 * 60 * 1000;
let economicCache = { csv: null, fetchedAt: 0 };

async function fetchEconomicCsv() {
    const nowYear = new Date().getUTCFullYear();
    const chunks = [[2000, 2009], [2010, 2019], [2020, nowYear]];
    const points = new Map();
    for (const [startYear, endYear] of chunks) {
        const url = `https://api.bls.gov/publicAPI/v2/timeseries/data/${ECONOMIC_SERIES}?startyear=${startYear}&endyear=${endYear}`;
        const response = await axios.get(url, { timeout: 15000 });
        const series = response.data?.Results?.series?.[0];
        if (!series?.data) throw new Error(`BLS returned no data for ${startYear}-${endYear}`);
        for (const row of series.data) {
            const month = parseInt(row.period.slice(1), 10);
            if (row.period[0] !== 'M' || month < 1 || month > 12) continue;
            const value = parseFloat(row.value);
            if (Number.isNaN(value)) continue;
            const date = `${row.year}-${String(month).padStart(2, '0')}-01`;
            if (date >= '2000-12-01') points.set(date, value);
        }
    }
    if (points.size === 0) throw new Error('BLS returned no usable points');
    const lines = ['observation_date,JTS1000OSL'];
    for (const date of [...points.keys()].sort()) {
        lines.push(`${date},${points.get(date)}`);
    }
    return lines.join('\n');
}

app.get('/api/economic', async (req, res) => {
    try {
        if (!economicCache.csv || Date.now() - economicCache.fetchedAt > ECONOMIC_CACHE_MS) {
            economicCache = { csv: await fetchEconomicCsv(), fetchedAt: Date.now() };
        }
        res.setHeader('Content-Type', 'text/plain');
        res.send(economicCache.csv);
    } catch (error) {
        console.error(`[Economic Error] ${error.message}`);
        if (economicCache.csv) {
            res.setHeader('Content-Type', 'text/plain');
            return res.send(economicCache.csv);
        }
        res.status(500).send("Economic data unavailable");
    }
});

app.listen(PORT, '0.0.0.0', () => console.log(`Server running on ${PORT}`));
