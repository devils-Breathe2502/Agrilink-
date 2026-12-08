/**
 * AgriLink APMC Mandi Price Service
 * Connects directly to the Government of India Open Data Platform (data.gov.in)
 * Dataset: "Current Daily Price of Various Commodities from Various Markets (Mandis)"
 * Resource ID: 9ef84268-d588-465a-a308-a864a43d0070
 */

const https = require('https');
const fs = require('fs');
const path = require('path');
require('dotenv').config();

const RESOURCE_ID = '9ef84268-d588-465a-a308-a864a43d0070';
const BASE_URL = 'https://api.data.gov.in/resource/' + RESOURCE_ID;
const DISK_CACHE_PATH = path.join(__dirname, '.apmc_cache.json');

// In-memory cache to minimize network calls and respect rate limits (30 min cache)
let priceCache = {
    state: null,
    timestamp: 0,
    records: [],
    isPreviousDay: false
};
const CACHE_TTL_MS = 30 * 60 * 1000;

function readDiskCache(state) {
    try {
        if (!fs.existsSync(DISK_CACHE_PATH)) return null;
        const raw = JSON.parse(fs.readFileSync(DISK_CACHE_PATH, 'utf8'));
        if (raw && raw[state] && Array.isArray(raw[state].records) && raw[state].records.length > 0) {
            return raw[state];
        }
    } catch (e) {}
    return null;
}

function writeDiskCache(state, records) {
    try {
        let existing = {};
        if (fs.existsSync(DISK_CACHE_PATH)) {
            existing = JSON.parse(fs.readFileSync(DISK_CACHE_PATH, 'utf8')) || {};
        }
        existing[state] = {
            arrivalDate: records[0]?.arrival_date || null,
            savedAt: Date.now(),
            records
        };
        fs.writeFileSync(DISK_CACHE_PATH, JSON.stringify(existing, null, 2), 'utf8');
    } catch (e) {}
}

function fetchFromApi(queryUrl) {
    return new Promise((resolve) => {
        const req = https.get(queryUrl, { timeout: 6000 }, (res) => {
            let data = '';
            res.on('data', chunk => data += chunk);
            res.on('end', () => {
                try {
                    const parsed = JSON.parse(data);
                    if (parsed.status === 'ok' && Array.isArray(parsed.records) && parsed.records.length > 0) {
                        resolve(parsed.records);
                    } else {
                        resolve(null);
                    }
                } catch (e) {
                    resolve(null);
                }
            });
        });
        req.on('timeout', () => { req.destroy(); resolve(null); });
        req.on('error', () => resolve(null));
    });
}

/**
 * Fetch raw records from data.gov.in
 * Priority:
 * 1. Today's live records for the requested state
 * 2. Previous day's saved live records for the requested state (disk cache)
 * 3. Live records from data.gov.in (all-India / neighboring states) if no state cache exists yet
 */
async function fetchRawMandiData(state = 'Karnataka', limit = 100) {
    const apiKey = process.env.DATA_GOV_IN_API_KEY || '579b464db66ec23bdd000001d03a33c4ce204cdc7ebaf06c2b3a9eef';
    if (!apiKey) return null;

    // Return in-memory cached data if fresh
    const now = Date.now();
    if (priceCache.state === state && (now - priceCache.timestamp < CACHE_TTL_MS) && priceCache.records.length > 0) {
        return { records: priceCache.records, isPreviousDay: priceCache.isPreviousDay };
    }

    // 1. Try today's live feed for requested state
    const stateUrl = `${BASE_URL}?api-key=${apiKey}&format=json&limit=${limit}&filters[state]=${encodeURIComponent(state)}`;
    const stateRecords = await fetchFromApi(stateUrl);
    if (stateRecords && stateRecords.length > 0) {
        writeDiskCache(state, stateRecords);
        priceCache = { state, timestamp: now, records: stateRecords, isPreviousDay: false };
        return { records: stateRecords, isPreviousDay: false };
    }

    // 2. If today's state feed is empty (e.g. early morning before mandis upload), use previous day's saved live records
    const prevCache = readDiskCache(state);
    if (prevCache && prevCache.records.length > 0) {
        priceCache = { state, timestamp: now, records: prevCache.records, isPreviousDay: true };
        return { records: prevCache.records, isPreviousDay: true };
    }

    return null;
}

/**
 * Get curated daily APMC prices for display in WhatsApp
 */
async function getLiveApmcSummary(state = 'Karnataka') {
    const result = await fetchRawMandiData(state, 100);
    if (!result || !result.records || result.records.length === 0) {
        return { isLive: false, items: [] };
    }
    const { records, isPreviousDay } = result;

    const items = [];
    const seenCommodities = new Set();

    // Priority commodities to look for first
    const targetKeywords = [
        { key: 'tomato', emoji: '🍅', nameEn: 'Tomatoes', nameKn: 'ಟೊಮ್ಯಾಟೊ', nameHi: 'टमाटर' },
        { key: 'onion', emoji: '🧅', nameEn: 'Onions (Red)', nameKn: 'ಈರುಳ್ಳಿ (ಕೆಂಪು)', nameHi: 'प्याज (लाल)' },
        { key: 'potato', emoji: '🥔', nameEn: 'Potatoes', nameKn: 'ಆಲೂಗಡ್ಡೆ', nameHi: 'आलू' },
        { key: 'brinjal', emoji: '🍆', nameEn: 'Brinjal', nameKn: 'ಬದನೆಕಾಯಿ', nameHi: 'बैंगन' },
        { key: 'gourd', emoji: '🥒', nameEn: 'Bottle Gourd', nameKn: 'ಸೋರೆಕಾಯಿ', nameHi: 'लौकी' },
        { key: 'ragi', emoji: '🌾', nameEn: 'Ragi (Finger Millet)', nameKn: 'ರಾಗಿ', nameHi: 'रागी' },
        { key: 'paddy', emoji: '🌾', nameEn: 'Paddy / Rice', nameKn: 'ಭತ್ತ / ಅಕ್ಕಿ', nameHi: 'धान / चावल' },
        { key: 'jowar', emoji: '🌽', nameEn: 'Jowar (Sorghum)', nameKn: 'ಜೋಳ', nameHi: 'ज्वार' }
    ];

    for (const t of targetKeywords) {
        const match = records.find(r =>
            r.commodity &&
            r.commodity.toLowerCase().includes(t.key) &&
            parseFloat(r.modal_price) >= 100
        );
        if (match && !seenCommodities.has(match.commodity)) {
            seenCommodities.add(match.commodity);
            const modalPerQuintal = parseFloat(match.modal_price);
            const mandiKg = parseFloat((modalPerQuintal / 100).toFixed(2));
            const agrilinkKg = parseFloat((mandiKg * 1.10).toFixed(2)); // +10% assured farmer margin

            items.push({
                emoji: t.emoji,
                nameEn: t.nameEn,
                nameKn: t.nameKn,
                nameHi: t.nameHi,
                commodityRaw: match.commodity,
                market: match.market,
                arrivalDate: match.arrival_date,
                mandiPriceKg: mandiKg,
                agrilinkPriceKg: agrilinkKg,
                marginPct: '+10%'
            });
        }
    }

    // If some target commodities were not in today's arrivals, append other fresh records
    if (items.length < 5) {
        for (const r of records) {
            if (items.length >= 6) break;
            const modalVal = parseFloat(r.modal_price);
            if (!seenCommodities.has(r.commodity) && modalVal >= 100) {
                seenCommodities.add(r.commodity);
                const mandiKg = parseFloat((modalVal / 100).toFixed(2));
                const agrilinkKg = parseFloat((mandiKg * 1.10).toFixed(2));

                items.push({
                    emoji: '🌱',
                    nameEn: r.commodity,
                    nameKn: r.commodity,
                    nameHi: r.commodity,
                    commodityRaw: r.commodity,
                    market: r.market,
                    arrivalDate: r.arrival_date,
                    mandiPriceKg: mandiKg,
                    agrilinkPriceKg: agrilinkKg,
                    marginPct: '+10%'
                });
            }
        }
    }

    return {
        isLive: items.length > 0,
        isPreviousDay,
        arrivalDate: records[0]?.arrival_date || 'Today',
        state: records[0]?.state || state,
        items
    };
}

/**
 * Standard Karnataka APMC benchmark fallback
 */
function getFallbackPrices() {
    return [
        { emoji: '🍅', nameEn: 'Tomatoes (Grade A)', nameKn: 'ಟೊಮ್ಯಾಟೊ (ಗ್ರೇಡ್ A)', nameHi: 'टमाटर (ग्रेड A)', market: 'Mandya APMC', mandiPriceKg: 26.0, agrilinkPriceKg: 28.50, marginPct: '+9%' },
        { emoji: '🧅', nameEn: 'Onions (Red)', nameKn: 'ಈರುಳ್ಳಿ (ಕೆಂಪು)', nameHi: 'प्याज (लाल)', market: 'Chitradurga APMC', mandiPriceKg: 32.0, agrilinkPriceKg: 35.00, marginPct: '+9%' },
        { emoji: '🥔', nameEn: 'Potatoes', nameKn: 'ಆಲೂಗಡ್ಡೆ', nameHi: 'आलू', market: 'Hassan APMC', mandiPriceKg: 20.0, agrilinkPriceKg: 22.50, marginPct: '+12%' },
        { emoji: '🥕', nameEn: 'Carrots (Ooty)', nameKn: 'ಕ್ಯಾರೆಟ್ (ಊಟಿ)', nameHi: 'गाजर (ऊटी)', market: 'Mysore APMC', mandiPriceKg: 38.0, agrilinkPriceKg: 42.00, marginPct: '+10%' },
        { emoji: '🥬', nameEn: 'Cabbage', nameKn: 'ಕೋಸು', nameHi: 'पत्तागोभी', market: 'Bangalore APMC', mandiPriceKg: 14.0, agrilinkPriceKg: 16.00, marginPct: '+14%' }
    ];
}

/**
 * Format Mandi Prices message for WhatsApp based on language
 */
async function getFormattedMandiPrices(lang = 'en', state = 'Karnataka') {
    const summary = await getLiveApmcSummary(state);
    if (!summary.items || summary.items.length === 0) {
        return `⚠️ *${state} APMC mandis have not published today's prices on data.gov.in yet.*\nPlease check back shortly once today's Karnataka mandi arrivals are uploaded, or reply *MENU* to return.`;
    }
    const dateLabel = summary.arrivalDate || 'Today';
    const liveTag = summary.isPreviousDay
        ? `📅 Yesterday's Karnataka APMC Prices (${dateLabel})`
        : `✅ Today's Live Karnataka APMC Prices (${dateLabel})`;

    if (lang === 'kn') {
        const titleKn = summary.isPreviousDay
            ? `📊 *ನಿನ್ನೆಯ ಎಪಿಎಂಸಿ ಮಂಡಿ ದರಗಳು (${summary.state || 'ಕರ್ನಾಟಕ'} APMC)*`
            : `📊 *ಇಂದಿನ ಎಪಿಎಂಸಿ ಮಂಡಿ ದರಗಳು (${summary.state || 'ಕರ್ನಾಟಕ'} APMC)*`;
        const srcKn = summary.isPreviousDay
            ? `📅 ನಿನ್ನೆಯ Karnataka APMC ದರಗಳು (${dateLabel})`
            : `✅ ಇಂದಿನ Live Agmarknet APMC ದರಗಳು (${dateLabel})`;
        let msg = `${titleKn}\n━━━━━━━━━━━━━━━━━━━━━━\n`;
        msg += `📡 *ಮೂಲ:* ${srcKn}\n\n`;

        summary.items.forEach(item => {
            msg += `• ${item.emoji} *${item.nameKn || item.nameEn}:*\n`;
            msg += `   - ಮಂಡಿ ದರ: ₹${item.mandiPriceKg.toFixed(2)}/ಕೆಜಿ (${item.market})\n`;
            msg += `   - ಅಗ್ರಿಲಿಂಕ್ ನೇರ ದರ: *₹${item.agrilinkPriceKg.toFixed(2)}/ಕೆಜಿ* (${item.marginPct})\n`;
        });

        msg += `\n⚡ *ಅಗ್ರಿಲಿಂಕ್ ಲಾಭ:* ಯಾವುದೇ ಮಧ್ಯವರ್ತಿ ಶುಲ್ಕವಿಲ್ಲದೆ ಗ್ರಾಹಕರ ಬೆಲೆಯ 68% ನೇರ ಪಾವತಿ ರೈತರ UPI ಗೆ ಜಮೆಯಾಗುತ್ತದೆ!\n\nಹೊಸ ಕೊಯ್ಲು ಘೋಷಿಸಲು *3* ಎಂದು ಉತ್ತರಿಸಿ ಅಥವಾ *MENU* ಟೈಪ್ ಮಾಡಿ.`;
        return msg;
    }

    if (lang === 'hi') {
        const titleHi = summary.isPreviousDay
            ? `📊 *कल के मंडी भाव (${summary.state || 'कर्नाटक'} APMC संदर्भ)*`
            : `📊 *आज के मंडी भाव (${summary.state || 'कर्नाटक'} APMC संदर्भ)*`;
        const srcHi = summary.isPreviousDay
            ? `📅 कल के Karnataka APMC भाव (${dateLabel})`
            : `✅ आज के Live Agmarknet APMC भाव (${dateLabel})`;
        let msg = `${titleHi}\n━━━━━━━━━━━━━━━━━━━━━━\n`;
        msg += `📡 *स्रोत:* ${srcHi}\n\n`;

        summary.items.forEach(item => {
            msg += `• ${item.emoji} *${item.nameHi || item.nameEn}:*\n`;
            msg += `   - मंडी भाव: ₹${item.mandiPriceKg.toFixed(2)}/किग्रा (${item.market})\n`;
            msg += `   - एग्रीलिंक डायरेक्ट: *₹${item.agrilinkPriceKg.toFixed(2)}/किग्रा* (${item.marginPct})\n`;
        });

        msg += `\n⚡ *एग्रीलिंक लाभ:* 0% बिचौलिया कमीशन — उपभोक्ता मूल्य का 68% सीधा भुगतान किसान के बैंक/UPI खाते में!\n\nफसल घोषणा के लिए *3* या मुख्य मेनू के लिए *MENU* लिखें।`;
        return msg;
    }

    const titleEn = summary.isPreviousDay
        ? `📊 *Yesterday's Mandi Prices (${summary.state || 'Karnataka'} APMC)*`
        : `📊 *Today's Mandi Prices (${summary.state || 'Karnataka'} APMC)*`;
    let msg = `${titleEn}\n━━━━━━━━━━━━━━━━━━━━━━\n`;
    msg += `📡 *Data Source:* ${liveTag}\n\n`;

    summary.items.forEach(item => {
        msg += `• ${item.emoji} *${item.nameEn}:*\n`;
        msg += `   - APMC Mandi: ₹${item.mandiPriceKg.toFixed(2)}/kg (${item.market})\n`;
        msg += `   - AgriLink Direct: *₹${item.agrilinkPriceKg.toFixed(2)}/kg* (${item.marginPct})\n`;
    });

    msg += `\n⚡ *AgriLink Advantage:* Farmers receive an assured 68% direct payout with 0% middleman deduction!\n\nReply *3* to Declare Upcoming Harvest, or *MENU* to return.`;
    return msg;
}

module.exports = {
    getLiveApmcSummary,
    getFormattedMandiPrices
};
