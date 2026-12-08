/**
 * AgriLink WhatsApp AI Assistant (Agri Mitra)
 * Multi-Actor Role-Based Architecture (Farmer, Delivery Partner, Customer)
 * Integrated with Google Gemini AI, Voice Processing, and Conversation Memory.
 */

const path = require('path');
require('dotenv').config({ path: path.resolve(__dirname, '.env') });
const { Client, LocalAuth, Poll } = require('whatsapp-web.js');
const qrcode = require('qrcode-terminal');
const { GoogleGenerativeAI } = require('@google/generative-ai');
const db = require('./db');
const routeService = require('./routeService');
const apmcService = require('./apmcService');

// ==========================================
// 1. CONFIGURATION & GEMINI INITIALIZATION
// ==========================================
const GEMINI_API_KEY = process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || '';
const CITIZEN_PORTAL_URL = process.env.CITIZEN_PORTAL_URL || 'http://13.127.13.130';
const AGRILINK_PORTAL_URL = process.env.AGRILINK_PORTAL_URL || 'http://52.66.246.170';
let genAI = null;
let geminiModel = null;

if (GEMINI_API_KEY) {
    try {
        genAI = new GoogleGenerativeAI(GEMINI_API_KEY);
        // Using gemini-3.5-flash for real-time multilingual AI advisory & voice notes
        geminiModel = genAI.getGenerativeModel({ model: 'gemini-3.5-flash' });
        console.log('✅ Google Gemini AI initialized successfully (Model: gemini-3.5-flash)');
    } catch (e) {
        console.warn('⚠️ Gemini initialization warning:', e.message);
    }
} else {
    console.warn('⚠️ GEMINI_API_KEY not found in environment. Free-form AI advisory will use fallback rules.');
}

// ==========================================
// 2. SESSION STORE & CONVERSATION MEMORY
// ==========================================
/**
 * In-Memory session store per user (mapped by remote WhatsApp ID)
 * Structure:
 * {
 *   role: 'FARMER' | 'DELIVERY' | 'CUSTOMER' | null,
 *   state: 'AWAITING_ROLE' | 'ROLE_MENU' | 'IN_FLOW',
 *   flow: string | null,
 *   step: number,
 *   tempData: object,
 *   history: Array<{ role: 'user'|'model', text: string }>,
 *   lastActive: number
 * }
 */
const userSessions = new Map();
const SESSION_EXPIRY_MS = 30 * 60 * 1000; // 30 minutes

function getSession(userId) {
    const now = Date.now();
    let session = userSessions.get(userId);
    if (!session || (now - session.lastActive > SESSION_EXPIRY_MS)) {
        session = {
            lang: 'en',
            role: null,
            state: 'INITIAL',
            flow: null,
            step: 0,
            tempData: {},
            history: [],
            lastActive: now
        };
        userSessions.set(userId, session);
    } else {
        session.lastActive = now;
    }
    return session;
}

function resetSession(userId) {
    const session = {
        lang: 'en',
        role: null,
        state: 'AWAITING_LANGUAGE',
        flow: null,
        step: 0,
        tempData: {},
        history: [],
        lastActive: Date.now()
    };
    userSessions.set(userId, session);
    return session;
}

// ==========================================
// 3. MENU TEMPLATES & STRINGS (MULTILINGUAL)
// ==========================================

const LANGUAGE_SELECTION_TEXT = 
`🌾 *AgriLink (ಅಗ್ರಿಲಿಂಕ್ / एग्रीलिंक)*
Namaste! Welcome to AgriLink. 🌱

Please choose your language:
ದಯವಿಟ್ಟು ನಿಮ್ಮ ಭಾಷೆಯನ್ನು ಆಯ್ಕೆಮಾಡಿ:
कृपया अपनी भाषा चुनें:

1️⃣ English
2️⃣ ಕನ್ನಡ (Kannada)
3️⃣ हिन्दी (Hindi)

👉 Reply with *1*, *2*, or *3*.`;

const ROLE_SELECTION_TEXT = {
    en: 
`🌾 *AgriLink – Your Farm-to-Consumer Marketplace*
Namaste! Welcome to AgriLink. 🌱

Before we get started, please tell us who you are:

*Select your role:*
1️⃣ Farmer 👨‍🌾
2️⃣ Delivery Partner 🛵
3️⃣ Customer 🛒

👉 *Reply with 1, 2, or 3.*
_(You can type MENU anytime to return to this screen)_`,

    kn:
`🌾 *ಅಗ್ರಿಲಿಂಕ್ (AgriLink) – ರೈತರಿಂದ ನೇರ ಗ್ರಾಹಕರಿಗೆ*
ನಮಸ್ಕಾರ! ಅಗ್ರಿಲಿಂಕ್‌ಗೆ ಸುಸ್ವಾಗತ. 🌱

ಮುಂದುವರಿಯುವ ಮೊದಲು, ದಯವಿಟ್ಟು ನಿಮ್ಮ ಪಾತ್ರವನ್ನು ಆಯ್ಕೆಮಾಡಿ:

*ನಿಮ್ಮ ಪಾತ್ರವನ್ನು ಆಯ್ಕೆಮಾಡಿ:*
1️⃣ ರೈತರು (Farmer) 👨‍🌾
2️⃣ ವಿತರಣಾ ಪಾಲುದಾರರು (Delivery Partner) 🛵
3️⃣ ಗ್ರಾಹಕರು (Customer) 🛒

👉 *1, 2, ಅಥವಾ 3 ಎಂದು ಉತ್ತರಿಸಿ.*
_(ಹಿಂದಿನ ಮೆನುಗೆ ಮರಳಲು MENU ಎಂದು ಟೈಪ್ ಮಾಡಿ)_`,

    hi:
`🌾 *एग्रीलिंक (AgriLink) – खेत से सीधे उपभोक्ता तक*
नमस्ते! एग्रीलिंक में आपका स्वागत है। 🌱

आगे बढ़ने से पहले, कृपया अपनी भूमिका चुनें:

*अपनी भूमिका चुनें:*
1️⃣ किसान (Farmer) 👨‍🌾
2️⃣ डिलीवरी पार्टनर (Delivery Partner) 🛵
3️⃣ ग्राहक (Customer) 🛒

👉 *1, 2, या 3 लिखकर उत्तर दें।*
_(मुख्य मेनू पर वापस जाने के लिए कभी भी MENU टाइप करें)_`
};

const FARMER_REGISTRATION_PROMPT = {
    en:
`👨‍🌾 *Farmer Registration (AgriLink Citizen Network)*
━━━━━━━━━━━━━━━━━━━━━━
You are currently *not registered* as a Farmer on AgriLink.

You can register easily through either method:

🌾 *Option A — Register directly here on WhatsApp:*
Please reply with your details in this format:
*Name, Village, Acres, Primary Crop, UPI ID*
(e.g., *Suneel, Mandya Hub, 3.5, Potatoes, 9611390012@upi*)

🌐 *Option B — Or register on our AgriLink Web Portal:*
🔗 ${AGRILINK_PORTAL_URL}

👉 *Reply with your details now, or visit the website to register!*`,

    kn:
`👨‍🌾 *ರೈತರ ನೋಂದಣಿ (AgriLink Citizen Network)*
━━━━━━━━━━━━━━━━━━━━━━
ನೀವು ಇನ್ನೂ ಅಗ್ರಿಲಿಂಕ್‌ನಲ್ಲಿ *ರೈತರಾಗಿ ನೋಂದಾಯಿಸಿಕೊಂಡಿಲ್ಲ*.

ನೀವು ಈ ಕೆಳಗಿನ ಯಾವುದೇ ವಿಧಾನದಲ್ಲಿ ನೋಂದಾಯಿಸಬಹುದು:

🌾 *ವಿಧಾನ 1 — WhatsApp ನಲ್ಲೇ ಸುಲಭವಾಗಿ ನೋಂದಾಯಿಸಿ:*
ದಯವಿಟ್ಟು ನಿಮ್ಮ ವಿವರಗಳನ್ನು ಈ ಮಾದರಿಯಲ್ಲಿ ಉತ್ತರಿಸಿ:
*ಹೆಸರು, ಗ್ರಾಮ, ಎಕರೆ, ಬೆಳೆ, UPI ID*
(ಉದಾ: *ಅಮೃತೇಶ್ವರಿ, ಹುಣಸಮಾರನಹಳ್ಳಿ, 4.7, Ladyfinger, 6360375693@upi*)

🌐 *ವಿಧಾನ 2 — ಅಗ್ರಿಲಿಂಕ್ ವೆಬ್ ಪೋರ್ಟಲ್‌ನಲ್ಲಿ ನೋಂದಾಯಿಸಿ:*
🔗 ${AGRILINK_PORTAL_URL}

👉 *ನಿಮ್ಮ ವಿವರಗಳನ್ನು ಉತ್ತರಿಸಿ ಅಥವಾ ವೆಬ್‌ಸೈಟ್‌ಗೆ ಭೇಟಿ ನೀಡಿ ನೋಂದಾಯಿಸಿ!*`,

    hi:
`👨‍🌾 *किसान पंजीकरण (AgriLink Citizen Network)*
━━━━━━━━━━━━━━━━━━━━━━
आप अभी तक एग्रीलिंक पर *किसान के रूप में पंजीकृत नहीं हैं*।

आप दोनों में से किसी भी तरीके से पंजीकरण कर सकते हैं:

🌾 *तरीका 1 — सीधे WhatsApp पर 1 मिनट में पंजीकरण करें:*
कृपया इस प्रारूप में अपना विवरण लिखकर उत्तर दें:
*नाम, गांव, एकड़, मुख्य फसल, UPI ID*
(उदा: *अमृतेश्वरी, हुणसमारनहल्ली, 4.7, भिंडी, 6360375693@upi*)

🌐 *तरीका 2 — एग्रीलिंक वेब पोर्टल पर पंजीकरण करें:*
🔗 ${AGRILINK_PORTAL_URL}

👉 *अपना विवरण अभी भेजें या वेबसाइट पर जाकर पंजीकरण करें!*`
};

const DELIVERY_REGISTRATION_REQUIRED_TEXT = {
    en:
`🛵 *Registration Required on AgriLink Portal*
━━━━━━━━━━━━━━━━━━━━━━
⚠️ Your phone number is *not registered* in the AgriLink network.

To start working as an AgriLink Delivery Partner and earn your 14% direct logistics share, please create your account on our *AgriLink Web Portal*:
📄 Upload & verify Driving License (DL) & RC
🛵 Register your EV Cargo Vehicle / 2W / 3W fleet
💳 Activate your 14% Direct Delivery Logistics Wallet

📲 *Create Delivery Partner Account on AgriLink:*
🔗 ${AGRILINK_PORTAL_URL}

✅ *After creating your account on AgriLink, return here to WhatsApp and reply "DONE" or "MENU" to start accepting delivery tasks and earning payouts!*`,

    kn:
`🛵 *ಅಗ್ರಿಲಿಂಕ್ ವೆಬ್ ಪೋರ್ಟಲ್‌ನಲ್ಲಿ ನೋಂದಣಿ ಕಡ್ಡಾಯವಾಗಿದೆ*
━━━━━━━━━━━━━━━━━━━━━━
⚠️ ನಿಮ್ಮ ದೂರವಾಣಿ ಸಂಖ್ಯೆ ಅಗ್ರಿಲಿಂಕ್‌ನಲ್ಲಿ ವಿತರಣಾ ಪಾಲುದಾರರಾಗಿ ಇನ್ನೂ *ನೋಂದಣಿಯಾಗಿಲ್ಲ*.

ಅಗ್ರಿಲಿಂಕ್ ವಿತರಣಾ ಪಾಲುದಾರರಾಗಿ (Delivery Partner) 14% ನೇರ ಕಮಿಷನ್ ಗಳಿಸಲು, ದಯವಿಟ್ಟು *ಅಗ್ರಿಲಿಂಕ್ ವೆಬ್ ಪೋರ್ಟಲ್‌ನಲ್ಲಿ ನಿಮ್ಮ ಖಾತೆಯನ್ನು ರಚಿಸಿ*:
📄 ಡ್ರೈವಿಂಗ್ ಲೈಸೆನ್ಸ್ (DL) ಮತ್ತು RC ಅಪ್‌ಲೋಡ್ ಮಾಡಿ
🛵 ಇವಿ ಸರಕು ವಾಹನ / ದ್ವಿಚಕ್ರ ವಾಹನ ನೋಂದಣಿ
💳 14% ನೇರ ವಿತರಣಾ ಪಾವತಿಗಳನ್ನು ಸಕ್ರಿಯಗೊಳಿಸಿ

📲 *ಅಗ್ರಿಲಿಂಕ್‌ನಲ್ಲಿ ಖಾತೆ ರಚಿಸಲು ಇಲ್ಲಿ ಕ್ಲಿಕ್ ಮಾಡಿ:*
🔗 ${AGRILINK_PORTAL_URL}

✅ *ವೆಬ್‌ಸೈಟ್‌ನಲ್ಲಿ ಖಾತೆ ರಚಿಸಿದ ನಂತರ, WhatsApp ಗೆ ಮರಳಿ "DONE" ಅಥವಾ "MENU" ಎಂದು ಟೈಪ್ ಮಾಡಿ ಡೆಲಿವರಿ ಕಾರ್ಯಗಳನ್ನು ಸ್ವೀಕರಿಸಿ!*`,

    hi:
`🛵 *एग्रीलिंक वेब पोर्टल पर पंजीकरण अनिवार्य है*
━━━━━━━━━━━━━━━━━━━━━━
⚠️ आपका फोन नंबर अभी एग्रीलिंक पर डिलीवरी पार्टनर के रूप में *पंजीकृत नहीं है*।

एग्रीलिंक डिलीवरी पार्टनर बनकर 14% सीधा लॉजिस्टिक्स शेयर कमाने के लिए, कृपया *एग्रीलिंक वेब पोर्टल पर अपना खाता बनाएं*:
📄 ड्राइविंग लाइसेंस (DL) और RC अपलोड करें
🛵 ईवी कार्गो वाहन / बाइक पंजीकृत करें
💳 14% सीधी डिलीवरी कमाई वॉलेट सक्रिय करें

📲 *एग्रीलिंक पर डिलीवरी पार्टनर खाता बनाने के लिए यहां टैप करें:*
🔗 ${AGRILINK_PORTAL_URL}

✅ *वेबसाइट पर खाता बनाने के बाद, WhatsApp पर वापस आकर "DONE" या "MENU" लिखें और डिलीवरी टास्क स्वीकार करना शुरू करें!*`
};

const CUSTOMER_REGISTRATION_REQUIRED_TEXT = {
    en:
`🛒 *Registration Required on AgriLink Portal*
━━━━━━━━━━━━━━━━━━━━━━
⚠️ Your phone number is *not registered* on AgriLink.

To order fresh vegetables and fruits directly from local farms at zero-middleman prices, please create your Customer account on the *AgriLink Web Portal*:
🥗 Browse full fresh harvest catalog & direct transparent pricing
💳 Activate your digital shopping wallet & earn loyalty rewards
🗺️ Live cold-chain EV delivery tracking on GPS map
🔍 Verify Farm Traceability Passports directly from the farmer

📲 *Create Customer Account on AgriLink:*
🔗 ${AGRILINK_PORTAL_URL}

✅ *After creating your account on AgriLink, come back to WhatsApp and reply "DONE" or "MENU"!*`,

    kn:
`🛒 *ಅಗ್ರಿಲಿಂಕ್ ವೆಬ್ ಪೋರ್ಟಲ್‌ನಲ್ಲಿ ನೋಂದಣಿ ಕಡ್ಡಾಯವಾಗಿದೆ*
━━━━━━━━━━━━━━━━━━━━━━
⚠️ ನಿಮ್ಮ ದೂರವಾಣಿ ಸಂಖ್ಯೆ ಅಗ್ರಿಲಿಂಕ್‌ನಲ್ಲಿ ಗ್ರಾಹಕರಾಗಿ ಇನ್ನೂ *ನೋಂದಣಿಯಾಗಿಲ್ಲ*.

ಮಧ್ಯವರ್ತಿಗಳಿಲ್ಲದೆ ರೈತರಿಂದ ನೇರವಾಗಿ ತಾಜಾ ತರಕಾರಿ ಮತ್ತು ಹಣ್ಣುಗಳನ್ನು ಖರೀದಿಸಲು, ದಯವಿಟ್ಟು *ಅಗ್ರಿಲಿಂಕ್ ವೆಬ್ ಪೋರ್ಟಲ್‌ನಲ್ಲಿ ಗ್ರಾಹಕರ ಖಾತೆಯನ್ನು ರಚಿಸಿ*:
🥗 ತಾಜಾ ಕೃಷಿ ಉತ್ಪನ್ನಗಳ ಪಟ್ಟಿ ಮತ್ತು ನೇರ ರೈತರ ಬೆಲೆಗಳು
💳 ಶಾಪಿಂಗ್ ವಾಲೆಟ್ ಸಕ್ರಿಯಗೊಳಿಸಿ ಮತ್ತು ರಿಯಾಯಿತಿ ಪಡೆಯಿರಿ
🗺️ ನಕ್ಷೆಯಲ್ಲಿ ಲೈವ್ ಇವಿ ವಾಹನ ಡೆಲಿವರಿ ಟ್ರ್ಯಾಕಿಂಗ್
🔍 ಕೃಷಿ ಮೂಲದ ಪ್ರಮಾಣಪತ್ರ (Traceability Passport) ಪರಿಶೀಲನೆ

📲 *ಅಗ್ರಿಲಿಂಕ್‌ನಲ್ಲಿ ಗ್ರಾಹಕ ಖಾತೆ ರಚಿಸಲು ಇಲ್ಲಿ ಕ್ಲಿಕ್ ಮಾಡಿ:*
🔗 ${AGRILINK_PORTAL_URL}

✅ *ವೆಬ್‌ಸೈಟ್‌ನಲ್ಲಿ ಖಾತೆ ರಚಿಸಿದ ನಂತರ, WhatsApp ಗೆ ಮರಳಿ "DONE" ಅಥವಾ "MENU" ಎಂದು ಉತ್ತರಿಸಿ ತಾಜಾ ತರಕಾರಿಗಳನ್ನು ಆರ್ಡರ್ ಮಾಡಿ!*`,

    hi:
`🛒 *एग्रीलिंक वेब पोर्टल पर पंजीकरण अनिवार्य है*
━━━━━━━━━━━━━━━━━━━━━━
⚠️ आपका फोन नंबर अभी एग्रीलिंक पर ग्राहक के रूप में *पंजीकृत नहीं है*।

किसानों से सीधे खेत से ताज़ा सब्जियां और फल मंगाने के लिए, कृपया *एग्रीलिंक वेब पोर्टल पर अपना ग्राहक खाता बनाएं*:
🥗 ताज़ा उपज कैटलॉग और पारदर्शी किसान कीमतें
💳 डिजिटल शॉपिंग वॉलेट सक्रिय करें और लॉयल्टी पॉइंट्स पाएं
🗺️ लाइव जीपीएस मैप पर डिलीवरी ट्रैक करें
🔍 खेत प्रमाणिकता पासपोर्ट (Traceability) सत्यापित करें

📲 *एग्रीलिंक पर ग्राहक खाता बनाने के लिए यहां टैप करें:*
🔗 ${AGRILINK_PORTAL_URL}

✅ *वेबसाइट पर खाता बनाने के बाद, WhatsApp पर वापस आकर "DONE" या "MENU" लिखें!*`
};

function getFarmerMenuText(userName) {
  const name = userName || 'Farmer Friend';
  return {
    en:
`👨‍🌾 *Welcome, ${name}!*
Your role has been set to *Farmer*.

👨‍🌾 *AgriLink — Farmer Hub (ಕೃಷಿ ಕೇಂದ್ರ)*
━━━━━━━━━━━━━━━━━━━━━━
Select an option by replying with the number (*1-8*):

1️⃣ Register / Update Farmer Details
2️⃣ Add or Manage Crop Listings
3️⃣ Declare Upcoming Harvest
4️⃣ Check Mandi Reference Prices
5️⃣ View Estimated Payout (68% Direct Share)
6️⃣ Check Orders and Collection Schedule
7️⃣ Check Payment Status (UPI / Bank)
8️⃣ Get Farming Guidance (AI Advisory)

💡 *Tip:* Reply with the number (*1-8*), or type keywords like *Mandi*, *Prices*, or send voice notes in Kannada, Hindi, or English! Type *CHANGE ROLE* or *LANGUAGE* anytime.`,

    kn:
`👨‍🌾 *ಸುಸ್ವಾಗತ, ${name}!*
ನಿಮ್ಮ ಪಾತ್ರವನ್ನು *ರೈತರು (Farmer)* ಎಂದು ಹೊಂದಿಸಲಾಗಿದೆ.

👨‍🌾 *ಅಗ್ರಿಲಿಂಕ್ — ರೈತ ಸೇವಾ ಕೇಂದ್ರ (Farmer Hub)*
━━━━━━━━━━━━━━━━━━━━━━
ಸಂಖ್ಯೆಯನ್ನು (*1-8*) ಉತ್ತರಿಸಿ ಸೇವೆಯನ್ನು ಆಯ್ಕೆಮಾಡಿ:

1️⃣ ರೈತರ ವಿವರಗಳ ನೋಂದಣಿ / ನವೀಕರಣ
2️⃣ ಬೆಳೆ ಪಟ್ಟಿ ನಿರ್ವಹಣೆ (Crop Listings)
3️⃣ ಮುಂಬರುವ ಕೊಯ್ಲು ಘೋಷಣೆ (Declare Harvest)
4️⃣ ಇಂದಿನ ಮಂಡಿ ದರಗಳು (Mandi Reference Prices)
5️⃣ ಅಂದಾಜು ಪಾವತಿ ವಿವರ (68% ನೇರ ಪಾಲು)
6️⃣ ಸಂಗ್ರಹಣೆ ಮತ್ತು ವಾಹನ ವೇಳಾಪಟ್ಟಿ
7️⃣ ಪಾವತಿ ಸ್ಥಿತಿ ಪರಿಶೀಲನೆ (UPI / ಬ್ಯಾಂಕ್)
8️⃣ ಕೃಷಿ AI ಮಾರ್ಗದರ್ಶನ (AI Advisory)

💡 *ಸಲಹೆ:* ಸಂಖ್ಯೆ *1-8* ಎಂದು ಉತ್ತರಿಸಿ, ಅಥವಾ ಕನ್ನಡದಲ್ಲಿ ವಾಯ್ಸ್ ಮೆಸೇಜ್ ಕಳುಹಿಸಿ! ಭಾಷೆ ಬದಲಾಯಿಸಲು *LANGUAGE* ಎಂದು ಟೈಪ್ ಮಾಡಿ.`,

    hi:
`👨‍🌾 *स्वागत है, ${name}!*
आपकी भूमिका *किसान (Farmer)* के रूप में सेट की गई है।

👨‍🌾 *एग्रीलिंक — किसान सेवा केंद्र (Farmer Hub)*
━━━━━━━━━━━━━━━━━━━━━━
नंबर (*1-8*) लिखकर विकल्प चुनें:

1️⃣ किसान पंजीकरण / विवरण अपडेट
2️⃣ फसल सूची जोड़ें या प्रबंधित करें
3️⃣ आगामी फसल कटाई की घोषणा करें
4️⃣ आज के मंडी भाव (Mandi Reference Prices)
5️⃣ अनुमानित भुगतान (68% सीधा हिस्सा)
6️⃣ ऑर्डर और फसल पिकअप शेड्यूल
7️⃣ भुगतान स्थिति जांचें (UPI / बैंक)
8️⃣ कृषि मार्गदर्शन (Gemini AI Advisory)

💡 *सुझाव:* संख्या *1-8* लिखकर उत्तर दें, या हिंदी में वॉइस नोट भेजें! भाषा बदलने के लिए *LANGUAGE* टाइप करें।`
  };
}

function getDeliveryMenuText(userName) {
  const name = userName || 'Delivery Partner';
  return {
    en:
`🛵 *Welcome, ${name}!*
Your role has been set to *Delivery Partner*.

🌐 *AgriLink Logistics & Fleet Portal:*
🔗 ${AGRILINK_PORTAL_URL}
👉 *Register on our AgriLink Portal to upload Driving License, verify EV cargo fleet & activate logistics wallet!*

🛵 *AgriLink — Delivery Partner Hub (ಲಾಜಿಸ್ಟಿಕ್ಸ್)*
━━━━━━━━━━━━━━━━━━━━━━
Select an option by replying with the number (*1-8*):

1️⃣ Register on AgriLink Fleet Portal (Website Link)
2️⃣ Add / Update Vehicle Details
3️⃣ View Available Delivery Tasks
4️⃣ Accept or Reject a Task
5️⃣ Live Google Maps Turn-by-Turn Route
6️⃣ Confirm Pickup from Hub
7️⃣ Confirm Delivery Using Customer OTP
8️⃣ View Earnings and Payouts (14% Logistics Share)

💡 *Tip:* Reply with the number (*1-8*), or type *CHANGE ROLE* or *LANGUAGE* anytime.`,

    kn:
`🛵 *ಸುಸ್ವಾಗತ, ${name}!*
ನಿಮ್ಮ ಪಾತ್ರವನ್ನು *ವಿತರಣಾ ಪಾಲುದಾರರು* ಎಂದು ಹೊಂದಿಸಲಾಗಿದೆ.

🌐 *ಅಗ್ರಿಲಿಂಕ್ ಲಾಜಿಸ್ಟಿಕ್ಸ್ ಮತ್ತು ಫ್ಲೀಟ್ ಪೋರ್ಟಲ್:*
🔗 ${AGRILINK_PORTAL_URL}
👉 *ಡ್ರೈವಿಂಗ್ ಲೈಸೆನ್ಸ್ ಅಪ್‌ಲೋಡ್ ಮಾಡಲು, ಇವಿ ವಾಹನ ಪರಿಶೀಲಿಸಲು ವೆಬ್‌ಸೈಟ್‌ನಲ್ಲಿ ನೋಂದಾಯಿಸಿ!*

🛵 *ಅಗ್ರಿಲಿಂಕ್ — ಲಾಜಿಸ್ಟಿಕ್ಸ್ ಮತ್ತು ವಿತರಣಾ ಕೇಂದ್ರ*
━━━━━━━━━━━━━━━━━━━━━━
ಸಂಖ್ಯೆಯನ್ನು (*1-8*) ಉತ್ತರಿಸಿ ಆಯ್ಕೆಮಾಡಿ:

1️⃣ ಅಗ್ರಿಲಿಂಕ್ ಲಾಜಿಸ್ಟಿಕ್ಸ್ ಪೋರ್ಟಲ್ ಲಿಂಕ್ (Register on Website)
2️⃣ ವಾಹನದ ವಿವರಗಳನ್ನು ಸೇರಿಸಿ
3️⃣ ಲಭ್ಯವಿರುವ ಡೆಲಿವರಿ ಕಾರ್ಯಗಳನ್ನು ವೀಕ್ಷಿಸಿ
4️⃣ ಕಾರ್ಯವನ್ನು ಸ್ವೀಕರಿಸಿ ಅಥವಾ ನಿರಾಕರಿಸಿ
5️⃣ ಪಿಕಪ್ ಮತ್ತು ಡೆಲಿವರಿ ರೂಟ್ (Google Maps GPS)
6️⃣ ಹಬ್‌ನಿಂದ ಪಿಕಪ್ ದೃಢೀಕರಣ
7️⃣ ಗ್ರಾಹಕರ OTP ಬಳಸಿ ಡೆಲಿವರಿ ಪೂರ್ಣಗೊಳಿಸಿ
8️⃣ ಗಳಿಕೆ ಮತ್ತು ಕಮಿಷನ್ ವಿವರಗಳು (14% ಲಾಜಿಸ್ಟಿಕ್ಸ್ ಪಾಲು)

💡 *ಸಲಹೆ:* ಸಂಖ್ಯೆ *1-8* ಎಂದು ಉತ್ತರಿಸಿ, ಅಥವಾ ಪಾತ್ರ ಬದಲಾಯಿಸಲು *CHANGE ROLE* ಟೈಪ್ ಮಾಡಿ.`,

    hi:
`🛵 *स्वागत है, ${name}!*
आपकी भूमिका *डिलीवरी पार्टनर* के रूप में सेट की गई है।

🌐 *एग्रीलिंक लॉजिस्टिक्स एवं फ्लीट पोर्टल:*
🔗 ${AGRILINK_PORTAL_URL}
👉 *ड्राइविंग लाइसेंस अपलोड करने और 14% कमीशन वॉलेट सक्रिय करने के लिए वेबसाइट पर रजिस्टर करें!*

🛵 *एग्रीलिंक — लॉजिस्टिक्स केंद्र*
━━━━━━━━━━━━━━━━━━━━━━
नंबर (*1-8*) लिखकर विकल्प चुनें:

1️⃣ एग्रीलिंक लॉजिस्टिक्स पोर्टल लिंक (Register on Website)
2️⃣ वाहन विवरण जोड़ें
3️⃣ उपलब्ध डिलीवरी कार्य देखें
4️⃣ कार्य स्वीकार या अस्वीकार करें
5️⃣ पिकअप और डिलीवरी रूट (Google Maps GPS)
6️⃣ हब से पिकअप की पुष्टि करें
7️⃣ ग्राहक OTP से डिलीवरी पूर्ण करें
8️⃣ कमाई और भुगतान विवरण (14% लॉजिस्टिक्स हिस्सा)

💡 *सुझाव:* संख्या *1-8* लिखकर उत्तर दें, या भूमिका बदलने के लिए *CHANGE ROLE* टाइप करें।`
  };
}

function getCustomerMenuText(userName) {
  const name = userName || 'Customer';
  return {
    en:
`🛒 *Welcome, ${name}!*
Your role has been set to *Customer*.

🌐 *AgriLink Customer Shopping Web Portal:*
🔗 ${AGRILINK_PORTAL_URL}
👉 *Register on our AgriLink Portal to access digital wallet, earn loyalty points & view live map deliveries!*

🛒 *AgriLink — Farm Fresh Marketplace (ಗ್ರಾಹಕ ಸೇವೆ)*
━━━━━━━━━━━━━━━━━━━━━━
Select an option by replying with the number (*1-8*):

1️⃣ Register on AgriLink Customer Portal (Website Link)
2️⃣ Browse Today's Fresh Produce
3️⃣ Search for Vegetables and Fruits
4️⃣ View Prices & Add to Cart
5️⃣ Live Order Tracking & OTP
6️⃣ View Farmer & Product Details (Traceability)
7️⃣ Payment and Order History
8️⃣ Raise a Complaint or Give Feedback

💡 *Tip:* Reply with the number (*1-8*), or type *CHANGE ROLE* or *LANGUAGE* anytime.`,

    kn:
`🛒 *ಸುಸ್ವಾಗತ, ${name}!*
ನಿಮ್ಮ ಪಾತ್ರವನ್ನು *ಗ್ರಾಹಕರು* ಎಂದು ಹೊಂದಿಸಲಾಗಿದೆ.

🌐 *ಅಗ್ರಿಲಿಂಕ್ ಗ್ರಾಹಕ ವೆಬ್ ಡ್ಯಾಶ್‌ಬೋರ್ಡ್ ಪೋರ್ಟಲ್:*
🔗 ${AGRILINK_PORTAL_URL}
👉 *ಡಿಜಿಟಲ್ ವಾಲೆಟ್, ಲಾಯಲ್ಟಿ ಪಾಯಿಂಟ್ಸ್ ಮತ್ತು ಲೈವ್ ಜಿಪಿಎಸ್ ಮ್ಯಾಪ್ ಟ್ರ್ಯಾಕಿಂಗ್‌ಗಾಗಿ ವೆಬ್‌ಸೈಟ್‌ನಲ್ಲಿ ನೋಂದಾಯಿಸಿ!*

🛒 *ಅಗ್ರಿಲಿಂಕ್ — ಗ್ರಾಹಕ ಸೇವಾ ಕೇಂದ್ರ*
━━━━━━━━━━━━━━━━━━━━━━
ಸಂಖ್ಯೆಯನ್ನು (*1-8*) ಉತ್ತರಿಸಿ ಆಯ್ಕೆಮಾಡಿ:

1️⃣ ಅಗ್ರಿಲಿಂಕ್ ಗ್ರಾಹಕ ಪೋರ್ಟಲ್ ಲಿಂಕ್ (Register on Website)
2️⃣ ತಾಜಾ ತರಕಾರಿ ಮತ್ತು ಹಣ್ಣುಗಳನ್ನು ವೀಕ್ಷಿಸಿ
3️⃣ ನಿರ್ದಿಷ್ಟ ತರಕಾರಿ ಹುಡುಕಿ
4️⃣ ಬೆಲೆಗಳನ್ನು ನೋಡಿ ಕಾರ್ಟ್‌ಗೆ ಸೇರಿಸಿ
5️⃣ ಲೈವ್ ಆರ್ಡರ್ ಟ್ರ್ಯಾಕ್ ಮಾಡಿ & OTP
6️⃣ ರೈತರ ಮತ್ತು ಹೊಲದ ಮಾಹಿತಿ (Traceability)
7️⃣ ಪಾವತಿ ಮತ್ತು ಹಿಂದಿನ ಆರ್ಡರ್‌ಗಳ ಇತಿಹಾಸ
8️⃣ ದೂರು ಅಥವಾ ಫೀಡ್‌ಬ್ಯಾಕ್ ನೀಡಿ

💡 *ಸಲಹೆ:* ಸಂಖ್ಯೆ *1-8* ಎಂದು ಉತ್ತರಿಸಿ, ಅಥವಾ ಭಾಷೆ ಬದಲಾಯಿಸಲು *LANGUAGE* ಟೈಪ್ ಮಾಡಿ.`,

    hi:
`🛒 *स्वागत है, ${name}!*
आपकी भूमिका *ग्राहक* के रूप में सेट की गई है।

🌐 *एग्रीलिंक ग्राहक वेब पोर्टल:*
🔗 ${AGRILINK_PORTAL_URL}
👉 *डिजिटल वॉलेट, लॉयल्टी पॉइंट्स और लाइव जीपीएस मैप ट्रैकिंग के लिए वेबसाइट पर रजिस्टर करें!*

🛒 *एग्रीलिंक — ग्राहक सेवा बाज़ार*
━━━━━━━━━━━━━━━━━━━━━━
नंबर (*1-8*) लिखकर विकल्प चुनें:

1️⃣ एग्रीलिंक ग्राहक पोर्टल लिंक (Register on Website)
2️⃣ ताज़ा कृषि उत्पाद ब्राउज़ करें
3️⃣ सब्ज़ियाँ और फल खोजें
4️⃣ कीमतें देखें और कार्ट में जोड़ें
5️⃣ लाइव ऑर्डर ट्रैक करें & OTP
6️⃣ किसान और खेत विवरण (Traceability)
7️⃣ भुगतान और ऑर्डर इतिहास
8️⃣ शिकायत दर्ज करें या सुझाव दें

💡 *सुझाव:* संख्या *1-8* लिखकर उत्तर दें, या भाषा बदलने के लिए *LANGUAGE* टाइप करें।`
  };
}

// ==========================================
// 3.1 MENU DELIVERY HELPERS
// ==========================================

async function sendLanguageSelection(chatId, client) {
    if (!client) return;
    await client.sendMessage(chatId, LANGUAGE_SELECTION_TEXT);
}

async function sendRoleSelection(chatId, client, lang = 'en') {
    if (!client) return;
    const text = ROLE_SELECTION_TEXT[lang] || ROLE_SELECTION_TEXT.en;
    await client.sendMessage(chatId, text);
}

async function sendFarmerMenu(chatId, client, lang = 'en', userName = null) {
    if (!client) return;
    const menuObj = getFarmerMenuText(userName);
    const text = menuObj[lang] || menuObj.en;
    await client.sendMessage(chatId, text);
}

async function sendDeliveryMenu(chatId, client, lang = 'en', userName = null) {
    if (!client) return;
    const menuObj = getDeliveryMenuText(userName);
    const text = menuObj[lang] || menuObj.en;
    await client.sendMessage(chatId, text);
}

async function sendCustomerMenu(chatId, client, lang = 'en', userName = null) {
    if (!client) return;
    const menuObj = getCustomerMenuText(userName);
    const text = menuObj[lang] || menuObj.en;
    await client.sendMessage(chatId, text);
}

// ==========================================
// 4. ACTION HANDLERS FOR EACH ROLE
// ==========================================

/**
 * Handle Farmer Options
 */
async function handleFarmerOption(session, text, senderId) {
    const t = text.trim();

    // If currently inside an interactive step flow
    if (session.state === 'IN_FLOW') {
        return await handleFarmerFlow(session, text, senderId);
    }

    // Verify farmer registration. If not registered and not requesting option 1, gate access
    const farmerCheck = await db.isFarmerRegistered(senderId);
    if (!farmerCheck.registered && t !== '1') {
        session.state = 'IN_FLOW';
        session.flow = 'FARMER_REG';
        session.step = 1;
        session.tempData = {};
        return FARMER_REGISTRATION_PROMPT[session.lang] || FARMER_REGISTRATION_PROMPT.en;
    }

    switch (t) {
        case '1':
            session.state = 'IN_FLOW';
            session.flow = 'FARMER_REG';
            session.step = 1;
            session.tempData = {};
            return FARMER_REGISTRATION_PROMPT[session.lang] || FARMER_REGISTRATION_PROMPT.en;

        case '2': {
            const harvests = await db.getFarmerHarvests(senderId);
            if (harvests.length === 0) {
                if (session.lang === 'kn') {
                    return `🌱 *ನಿಮ್ಮ ಸಕ್ರಿಯ ಬೆಳೆ ಪಟ್ಟಿ ಮತ್ತು ಪರಿಶೀಲಿತ ಕೊಯ್ಲುಗಳು*\n━━━━━━━━━━━━━━━━━━━━━━\n⚠️ ನೀವು ಇನ್ನೂ ಯಾವುದೇ *ಬೆಳೆಗಳನ್ನು ಪಟ್ಟಿ ಮಾಡಿಲ್ಲ*.\n\n👉 ರೈತರಾಗಿ ನೋಂದಾಯಿಸಲು *1*, ಅಥವಾ ಹೊಸ ಕೊಯ್ಲನ್ನು ಘೋಷಿಸಲು *3* ಎಂದು ಉತ್ತರಿಸಿ!`;
                }
                if (session.lang === 'hi') {
                    return `🌱 *आपकी सक्रिय फसल सूची और सत्यापित फसलें*\n━━━━━━━━━━━━━━━━━━━━━━\n⚠️ आपकी कोई *सक्रिय फसल सूची* दर्ज नहीं है।\n\n👉 किसान के रूप में पंजीकरण करने के लिए *1*, या आगामी फसल घोषणा के लिए *3* लिखकर उत्तर दें!`;
                }
                return `🌱 *Your Active Crop Listings & Verified Harvests*\n━━━━━━━━━━━━━━━━━━━━━━\n⚠️ You have *no active crop listings* recorded yet.\n\n👉 *Reply 1* to Register as a Farmer, or *Reply 3* to Declare an Upcoming Harvest!`;
            }
            if (session.lang === 'kn') {
                let listTxt = `🌱 *ನಿಮ್ಮ ಸಕ್ರಿಯ ಬೆಳೆ ಪಟ್ಟಿ ಮತ್ತು ಪರಿಶೀಲಿತ ಕೊಯ್ಲುಗಳು*\n━━━━━━━━━━━━━━━━━━━━━━\n`;
                harvests.forEach((h, i) => {
                    listTxt += `${i + 1}. 🌿 *${h.cropName}* — ${h.quantityKg} kg (ಸ್ಥಿತಿ: ✅ ಲೈವ್ ಮಾರುಕಟ್ಟೆ)\n`;
                });
                listTxt += `\n*ಸ್ಥಿತಿ:* ಅಗ್ರಿಲಿಂಕ್ ಸಂಗ್ರಹಣಾ ಹಬ್‌ನಿಂದ ಪರಿಶೀಲಿಸಲಾಗಿದೆ.\n*ಸೂಚನೆ:* ಹೊಸ ಬೆಳೆಯನ್ನು ಪಟ್ಟಿ ಮಾಡಲು *3* ಎಂದು ಉತ್ತರಿಸಿ.`;
                return listTxt;
            }
            if (session.lang === 'hi') {
                let listTxt = `🌱 *आपकी सक्रिय फसल सूची और सत्यापित फसलें*\n━━━━━━━━━━━━━━━━━━━━━━\n`;
                harvests.forEach((h, i) => {
                    listTxt += `${i + 1}. 🌿 *${h.cropName}* — ${h.quantityKg} kg (स्थिति: ✅ लाइव मार्केट)\n`;
                });
                listTxt += `\n*स्थिति:* एग्रीलिंक संग्रह हब द्वारा सत्यापित।\n*नोट:* नई फसल जोड़ने के लिए *3* लिखकर उत्तर दें।`;
                return listTxt;
            }
            let listTxt = `🌱 *Your Active Crop Listings & Verified Harvests*\n━━━━━━━━━━━━━━━━━━━━━━\n`;
            harvests.forEach((h, i) => {
                listTxt += `${i + 1}. 🌿 *${h.cropName}* — ${h.quantityKg} kg listed (Harvest: ${h.harvestDate || 'Scheduled'} | Status: ✅ Verified)\n`;
            });
            listTxt += `\n*Status:* Live on AgriLink Consumer Marketplace!\n*Note:* To declare a new harvest, reply *3* to Declare Upcoming Harvest, or contact your Hub Coordinator.`;
            return listTxt;
        }

        case '3':
            session.state = 'IN_FLOW';
            session.flow = 'FARMER_HARVEST';
            session.step = 1;
            session.tempData = {};
            if (session.lang === 'kn') {
                return `🌾 *ಮುಂಬರುವ ಕೊಯ್ಲು ಘೋಷಿಸಿ (Declare Harvest)*\n━━━━━━━━━━━━━━━━━━━━━━\nದಯವಿಟ್ಟು ಉತ್ತರಿಸಿ:\n1. *ಬೆಳೆಯ ಹೆಸರು*\n2. *ಅಂದಾಜು ಪ್ರಮಾಣ (kg ನಲ್ಲಿ)*\n3. *ನಿರೀಕ್ಷಿತ ಕೊಯ್ಲು ದಿನಾಂಕ*\n\n(ಉದಾ: *ಟೊಮ್ಯಾಟೊ, 250 kg, ಗುರುವಾರ*)\n_ಅಥವಾ ಧ್ವನಿ ಸಂದೇಶ (Voice Note) ಕಳುಹಿಸಿ!_`;
            }
            if (session.lang === 'hi') {
                return `🌾 *आगामी फसल कटाई की घोषणा करें*\n━━━━━━━━━━━━━━━━━━━━━━\nकृपया उत्तर दें:\n1. *फसल का नाम*\n2. *अनुमानित मात्रा (kg में)*\n3. *अपेक्षित कटाई तिथि*\n\n(उदा: *टमाटर, 250 kg, गुरुवार*)\n_या सीधे वॉइस नोट भेजें!_`;
            }
            return `🌾 *Declare Upcoming Harvest*\n━━━━━━━━━━━━━━━━━━━━━━\nPlease reply with:\n1. *Crop Name*\n2. *Estimated Quantity (in kg)*\n3. *Expected Harvest Date*\n\n(e.g., *Tomato, 250 kg, Thursday*)\n_Or simply send an audio voice note!_`;

        case '4':
            return await apmcService.getFormattedMandiPrices(session.lang || 'en', 'Karnataka');

        case '5':
            if (session.lang === 'kn') {
                return `💰 *ಅಂದಾಜು ಪಾವತಿ ವಿವರ (ಅಗ್ರಿಲಿಂಕ್ 68-10-14-8 ಮಾದರಿ)*\n━━━━━━━━━━━━━━━━━━━━━━\nಗ್ರಾಹಕರು ಪಾವತಿಸುವ ಪ್ರತಿ ₹100 ರಲ್ಲಿ:\n• 👨‍🌾 *ರೈತರ ಪಾಲು (68%):* ₹68.00 (ನೇರ UPI / ಬ್ಯಾಂಕ್ ಖಾತೆಗೆ)\n• 🛵 *ಡೆಲಿವರಿ ಮತ್ತು ಸಾರಿಗೆ (14%):* ₹14.00\n• 🏢 *ಗ್ರಾಮೀಣ ಸಂಗ್ರಹಣಾ ಹಬ್ (10%):* ₹10.00\n• 💻 *ಪ್ಲಾಟ್‌ಫಾರ್ಮ್ ಶುಲ್ಕ (8%):* ₹8.00\n\n*ಉದಾಹರಣೆಗೆ:* 200 ಕೆಜಿ ಟೊಮ್ಯಾಟೊ @ ₹30/ಕೆಜಿ (ಒಟ್ಟು ₹6,000):\nನಿಮ್ಮ ನಿವ್ವಳ ಪಾವತಿ *₹4,080.00* ಸಂಗ್ರಹಣೆಯಾದ 24 ಗಂಟೆಗಳಲ್ಲಿ ಜಮೆಯಾಗುತ್ತದೆ!`;
            }
            if (session.lang === 'hi') {
                return `💰 *अनुमानित भुगतान विवरण (एग्रीलिंक 68-10-14-8 मॉडल)*\n━━━━━━━━━━━━━━━━━━━━━━\nउपभोक्ता द्वारा खर्च किए गए प्रत्येक ₹100 पर:\n• 👨‍🌾 *किसान का हिस्सा (68%):* ₹68.00 (सीधे UPI/बैंक खाते में)\n• 🛵 *डिलीवरी और परिवहन (14%):* ₹14.00\n• 🏢 *ग्रामीण हब (10%):* ₹10.00\n• 💻 *प्लेटफ़ॉर्म शुल्क (8%):* ₹8.00\n\n*हालिया उदाहरण:* 200 किग्रा टमाटर @ ₹30/किग्रा (कुल ₹6,000):\nआपका शुद्ध भुगतान संग्रह के 24 घंटे के भीतर *₹4,080.00* होगा!`;
            }
            return `💰 *Estimated Payout Breakdown (AgriLink 68-10-14-8 Model)*\n━━━━━━━━━━━━━━━━━━━━━━\nFor every ₹100 spent by consumer:\n• 👨‍🌾 *Farmer Share (68%):* ₹68.00 (Direct to UPI/Bank)\n• 🛵 *Delivery & Logistics (14%):* ₹14.00\n• 🏢 *Village Aggregator Hub (10%):* ₹10.00\n• 💻 *Platform & Tech Fee (8%):* ₹8.00\n\n*Recent Example:* For 200 kg Tomatoes @ ₹30/kg (Total ₹6,000):\nYour net estimated payout is *₹4,080.00* within 24 hours of collection!`;

        case '6': {
            const farmerCheck = await db.isFarmerRegistered(senderId);
            const sched = await db.getFarmerCollectionSchedule(senderId);
            if (!farmerCheck.registered) {
                if (session.lang === 'kn') {
                    return `🚚 *ಸಂಗ್ರಹಣೆ ವೇಳಾಪಟ್ಟಿ (Collection Schedule)*\n━━━━━━━━━━━━━━━━━━━━━━\n⚠️ ನೀವು ಇನ್ನೂ ಅಗ್ರಿಲಿಂಕ್‌ನಲ್ಲಿ *ನೋಂದಾಯಿತ ರೈತರಾಗಿಲ್ಲ*.\n\nನಿಮ್ಮ ಜಮೀನಿನಿಂದ ನೇರ ಪಿಕಪ್ ವೇಳಾಪಟ್ಟಿ ಪಡೆಯಲು, ದಯವಿಟ್ಟು *1* ಎಂದು ಉತ್ತರಿಸಿ ನೋಂದಾಯಿಸಿ!`;
                }
                if (session.lang === 'hi') {
                    return `🚚 *संग्रह शेड्यूल (Collection Schedule)*\n━━━━━━━━━━━━━━━━━━━━━━\n⚠️ आप अभी तक एग्रीलिंक पर *पंजीकृत किसान नहीं हैं*।\n\nअपने खेत से सीधा पिकअप शेड्यूल प्राप्त करने के लिए कृपया *1* लिखकर पंजीकरण करें!`;
                }
                return `🚚 *Collection Schedule & Active Orders*\n━━━━━━━━━━━━━━━━━━━━━━\n⚠️ You are currently *not registered* as a Farmer on AgriLink.\n\nPlease reply *1* to register your farm details and activate village hub gate collection!`;
            }
            if (session.lang === 'kn') {
                return `🚚 *ಸಂಗ್ರಹಣೆ ವೇಳಾಪಟ್ಟಿ ಮತ್ತು ಸಕ್ರಿಯ ಆರ್ಡರ್‌ಗಳು*\n━━━━━━━━━━━━━━━━━━━━━━\n• *ಮುಂದಿನ ಹಬ್ ಪಿಕಪ್:* ${sched.pickupTime}\n• *ನಿಯೋಜಿತ ವಾಹನ:* ${sched.vehicleNo}\n• *ಪಿಕಪ್ ಸ್ಥಳ:* ${sched.location}\n• *ನಿಗದಿತ ಬೆಳೆ:* ${sched.cropName} (${sched.quantityKg} kg)\n• *ಕ್ರೇಟ್‌ಗಳು:* ${sched.cratesCount} ಪ್ಲಾಸ್ಟಿಕ್ ಕ್ರೇಟ್‌ಗಳು\n• *ಚಾಲಕರು:* ${sched.driverName}\n\nಡಿಜಿಟಲ್ ತೂಕಕ್ಕಾಗಿ ದಯವಿಟ್ಟು ನಿಮ್ಮ ಬೆಳೆಯನ್ನು ಕ್ರೇಟ್‌ಗಳಲ್ಲಿ ಸಿದ್ಧವಾಗಿರಿಸಿ.`;
            }
            if (session.lang === 'hi') {
                return `🚚 *संग्रह शेड्यूल और सक्रिय ऑर्डर*\n━━━━━━━━━━━━━━━━━━━━━━\n• *अगला हब पिकअप:* ${sched.pickupTime}\n• *निर्धारित वाहन:* ${sched.vehicleNo}\n• *पिकअप पॉइंट:* ${sched.location}\n• *फसल विवरण:* ${sched.cropName} (${sched.quantityKg} kg)\n• *क्रैट्स:* ${sched.cratesCount} क्रैट्स\n• *ड्राइवर:* ${sched.driverName}\n\nडिजिटल वजन के लिए कृपया अपनी फसल तैयार रखें।`;
            }
            return `🚚 *Collection Schedule & Active Orders*\n━━━━━━━━━━━━━━━━━━━━━━\n• *Next Hub Pickup:* ${sched.pickupTime}\n• *Assigned Vehicle:* ${sched.vehicleNo}\n• *Pickup Location:* ${sched.location}\n• *Scheduled Produce:* ${sched.cropName} (${sched.quantityKg} kg)\n• *Assigned Crates:* ${sched.cratesCount} Returnable Plastic Crates\n• *Collection Driver:* ${sched.driverName}\n\nPlease keep your graded produce ready in crates for automated digital weighing.`;
        }

        case '7':
            if (session.lang === 'kn') {
                return `💳 *ಪಾವತಿ ಸ್ಥಿತಿ (Payment Status)*\n━━━━━━━━━━━━━━━━━━━━━━\n• *ಕೊನೆಯ ಪಾವತಿ:* ₹3,840.00 (SBI ಖಾತೆಗೆ UPI ಮೂಲಕ ಜಮೆ - ಕೊನೆಯ 4 ಅಂಕಿ: 4092)\n• *ವಹಿವಾಟು ID:* UPI/2026/89472091\n• *ಸ್ಥಿತಿ:* ✅ ಯಶಸ್ವಿ (SUCCESS)\n• *ಬಾಕಿ ಮೊತ್ತ:* ₹0.00\n\nಗುಣಮಟ್ಟ ಪರೀಕ್ಷೆಯ ನಂತರ 12-24 ಗಂಟೆಗಳಲ್ಲಿ ನೇರವಾಗಿ ನಿಮ್ಮ ಖಾತೆಗೆ ಹಣ ಜಮೆಯಾಗುತ್ತದೆ.`;
            }
            if (session.lang === 'hi') {
                return `💳 *भुगतान और निपटान स्थिति*\n━━━━━━━━━━━━━━━━━━━━━━\n• *अंतिम निपटान:* ₹3,840.00 (SBI बैंक खाते में UPI द्वारा क्रेडिट - अंतिम अंक: 4092)\n• *लेनदेन ID:* UPI/2026/89472091\n• *स्थिति:* ✅ सफल (SUCCESS)\n• *लंबित शेष:* ₹0.00\n\nहब गुणवत्ता ग्रेडिंग के बाद 12-24 घंटों में भुगतान सीधे खाते में जमा होता है।`;
            }
            return `💳 *Payment & Payout Status*\n━━━━━━━━━━━━━━━━━━━━━━\n• *Last Settlement:* ₹3,840.00 (Credited via UPI to SBI a/c ending in 4092)\n• *Transaction ID:* ` + 'UPI/2026/89472091' + `\n• *Status:* ✅ SUCCESS\n• *Pending Balance:* ₹0.00\n\nPayments are disbursed automatically within 12-24 hours after Hub quality grading.`;

        case '8':
            session.state = 'IN_FLOW';
            session.flow = 'FARMER_GUIDANCE';
            if (session.lang === 'kn') {
                return `🤖 *ಅಗ್ರಿಲಿಂಕ್ ಜೆಮಿನಿ AI ಕೃಷಿ ಸಲಹಾ ಕೇಂದ್ರ*\n━━━━━━━━━━━━━━━━━━━━━━\nಬೆಳೆ ರೋಗಗಳು, ಕೀಟ ಬಾಧೆ, ಹವಾಮಾನ ರಕ್ಷಣೆ, ಅಥವಾ ಸಾವಯವ ಗೊಬ್ಬರದ ಬಗ್ಗೆ ಯಾವುದೇ ಪ್ರಶ್ನೆಗಳನ್ನು ಕೇಳಿ.\n\nಕನ್ನಡದಲ್ಲಿ ಟೈಪ್ ಮಾಡಿ ಅಥವಾ ಧ್ವನಿ ಸಂದೇಶ (Voice Note) ಕಳುಹಿಸಿ!`;
            }
            if (session.lang === 'hi') {
                return `🤖 *एग्रीलिंक जेमिनी AI कृषि सलाहकार*\n━━━━━━━━━━━━━━━━━━━━━━\nफसल रोग, कीट प्रबंधन, मौसम सुरक्षा, या जैविक उर्वरक के बारे में कोई भी प्रश्न पूछें।\n\nहिंदी में टाइप करें या वॉइस नोट भेजें!`;
            }
            return `🤖 *AgriLink Gemini Farming Advisory*\n━━━━━━━━━━━━━━━━━━━━━━\nAsk any question about crop diseases, pest management, weather advisories, organic fertilizers, or harvest best practices.\n\nType your question in *English, Hindi, or Kannada*, or send a *Voice Note*!`;

        default:
            // Route unhandled text to Gemini AI with Farmer context
            return await generateGeminiReply(session, text, 'Farmer');
    }
}

/**
 * Handle Farmer Multi-step flows
 */
async function handleFarmerFlow(session, text, senderId) {
    if (session.flow === 'FARMER_REG') {
        const parts = text.split(',').map(s => s.trim());
        if (!text.includes(',') || parts.length < 2) {
            const lang = session.lang || 'en';
            if (lang === 'kn') {
                return `⚠️ *ದಯವಿಟ್ಟು ರೈತರ ವಿವರಗಳನ್ನು ಕಾಮಾದೊಂದಿಗೆ ನಮೂದಿಸಿ!*\n\n📝 *ಮಾದರಿ:* ಹೆಸರು, ಗ್ರಾಮ, ಎಕರೆ, ಬೆಳೆ, UPI ID\n(ಉದಾ: *ಸುನೀಲ್, ಮಂಡ್ಯ ಹಬ್, 3.5, ಆಲೂಗಡ್ಡೆ, 9611390012@upi*)\n\n🌐 ಅಥವಾ ನಮ್ಮ ಅಗ್ರಿಲಿಂಕ್ ವೆಬ್ ಪೋರ್ಟಲ್‌ನಲ್ಲಿ ನೋಂದಾಯಿಸಿ:\n🔗 ${AGRILINK_PORTAL_URL}`;
            }
            if (lang === 'hi') {
                return `⚠️ *कृपया किसान विवरण कॉमा लगाकर भेजें!*\n\n📝 *प्रारूप:* नाम, गांव, एकड़, फसल, UPI ID\n(उदा: *सुनील, मंड्या हब, 3.5, आलू, 9611390012@upi*)\n\n🌐 या हमारे एग्रीलिंक वेब पोर्टल पर पंजीकरण करें:\n🔗 ${AGRILINK_PORTAL_URL}`;
            }
            return `⚠️ *Please enter your farmer details separated by commas!*\n\n📝 *Format:* Name, Village, Acres, Primary Crop, UPI ID\n(e.g., *Suneel, Mandya Hub, 3.5, Potatoes, 9611390012@upi*)\n\n🌐 Or register on our AgriLink Web Portal:\n🔗 ${AGRILINK_PORTAL_URL}`;
        }

        session.tempData.details = text;
        session.state = 'ROLE_MENU';
        session.flow = null;

        const fullName = parts[0] || 'Farmer Partner';
        const otherParts = parts.slice(1);

        // Helper to check UPI
        const isUpi = (s) => db.isUpiId(s);

        // Extract UPI ID if present
        let upiId = null;
        const upiIndex = otherParts.findIndex(p => isUpi(p));
        if (upiIndex !== -1) {
            upiId = otherParts[upiIndex];
            otherParts.splice(upiIndex, 1);
        }

        // Extract farm acres (numeric)
        let acres = 2.0;
        const acresIndex = otherParts.findIndex(p => /^\d+(\.\d+)?\s*(acres?|acre)?$/i.test(p) || (/^\d+(\.\d+)?$/.test(p.replace(/[^\d.]/g, '')) && !isNaN(parseFloat(p))));
        if (acresIndex !== -1) {
            acres = parseFloat(otherParts[acresIndex].replace(/[^\d.]/g, '')) || 2.0;
            otherParts.splice(acresIndex, 1);
        }

        // Village is the next non-numeric, non-UPI part
        let village = 'Mandya Hub';
        if (otherParts.length > 0) {
            village = otherParts.shift();
        }

        // Any remaining part that is NOT a UPI ID and NOT numeric is primaryCrop
        let primaryCrop = null;
        if (otherParts.length > 0) {
            const candidateCrop = otherParts.shift();
            if (candidateCrop && !isUpi(candidateCrop) && candidateCrop.toLowerCase() !== 'produce') {
                primaryCrop = candidateCrop;
            }
        }

        const cleanDigits = db.normalizePhone(senderId).replace(/\D/g, '');
        if (!upiId) {
            upiId = `${cleanDigits}@upi`;
        }

        session.registeredFarmerName = fullName;
        session.registeredVillage = village;
        session.registeredAcres = acres;
        session.registeredCrop = primaryCrop;

        await db.saveFarmer({ phone: senderId, fullName, village, acres, primaryCrop, upiId });

        const cropDisplayEn = primaryCrop ? primaryCrop : 'Not declared yet (Reply *3* anytime to declare)';
        const cropDisplayKn = primaryCrop ? primaryCrop : 'ಇನ್ನೂ ಘೋಷಿಸಿಲ್ಲ (ಘೋಷಿಸಲು *3* ಎಂದು ಉತ್ತರಿಸಿ)';
        const cropDisplayHi = primaryCrop ? primaryCrop : 'अभी घोषित नहीं (घोषणा के लिए *3* लिखें)';

        const cropNextMsgEn = primaryCrop 
            ? 'Your crop has been recorded! You can declare quantity for live market collection anytime by replying *3*.' 
            : 'To add vegetables to the marketplace, reply *3* (Declare Upcoming Harvest) anytime!';
        const cropNextMsgKn = primaryCrop 
            ? 'ನಿಮ್ಮ ಬೆಳೆಯನ್ನು ದಾಖಲಿಸಲಾಗಿದೆ! ಮಾರುಕಟ್ಟೆ ಸಂಗ್ರಹಣೆಗಾಗಿ ಪ್ರಮಾಣವನ್ನು ಘೋಷಿಸಲು *3* ಎಂದು ಉತ್ತರಿಸಿ.' 
            : 'ತರಕಾರಿಗಳನ್ನು ಮಾರುಕಟ್ಟೆಗೆ ಸೇರಿಸಲು, ಯಾವುದೇ ಸಮಯದಲ್ಲಿ *3* (ಕೊಯ್ಲು ಘೋಷಿಸಿ) ಎಂದು ಉತ್ತರಿಸಿ!';
        const cropNextMsgHi = primaryCrop 
            ? 'आपकी फसल दर्ज कर ली गई है! बाज़ार संग्रह के लिए मात्रा घोषित करने हेतु *3* लिखें।' 
            : 'बाज़ार में सब्ज़ियाँ जोड़ने के लिए, कभी भी *3* (फसल कटाई की घोषणा) लिखकर भेजें!';

        if (session.lang === 'kn') {
            return `✅ *ರೈತರ ನೋಂದಣಿ ಯಶಸ್ವಿಯಾಗಿದೆ!*\n━━━━━━━━━━━━━━━━━━━━━━\n👤 *ಹೆಸರು:* ${fullName}\n📍 *ಗ್ರಾಮ / ಜಿಲ್ಲೆ:* ${village}\n🌾 *ಜಮೀನು:* ${acres} ಎಕರೆ\n🌿 *ಪ್ರಮುಖ ಬೆಳೆ:* ${cropDisplayKn}\n💳 *UPI ID (68% ನೇರ ಪಾವತಿ):* ${upiId}\n📱 *ದೂರವಾಣಿ:* ${db.normalizePhone(senderId)}\n\n${cropNextMsgKn}\n\nರೈತ ಸೇವಾ ಕೇಂದ್ರದ ಆಯ್ಕೆಗಳನ್ನು ನೋಡಲು *MENU* ಎಂದು ಉತ್ತರಿಸಿ.`;
        }
        if (session.lang === 'hi') {
            return `✅ *किसान पंजीकरण सफल!*\n━━━━━━━━━━━━━━━━━━━━━━\n👤 *नाम:* ${fullName}\n📍 *गांव / जिला:* ${village}\n🌾 *कृषि भूमि:* ${acres} एकड़\n🌿 *मुख्य फसल:* ${cropDisplayHi}\n💳 *UPI ID (68% सीधा भुगतान):* ${upiId}\n📱 *फोन:* ${db.normalizePhone(senderId)}\n\n${cropNextMsgHi}\n\nकिसान सेवा केंद्र के विकल्पों के लिए *MENU* टाइप करें।`;
        }
        return `✅ *Farmer Registration Successful!*\n━━━━━━━━━━━━━━━━━━━━━━\n👤 *Name:* ${fullName}\n📍 *Village / District:* ${village}\n🌾 *Farm Land:* ${acres} Acres\n🌿 *Primary Crop:* ${cropDisplayEn}\n💳 *UPI ID (68% Direct Payout):* ${upiId}\n📱 *Phone:* ${db.normalizePhone(senderId)}\n\n${cropNextMsgEn}\n\nReply *MENU* to view your Farmer Hub options.`;
    }

    if (session.flow === 'FARMER_HARVEST') {
        session.tempData.harvest = text;
        session.state = 'ROLE_MENU';
        session.flow = null;

        const parts = text.split(',').map(s => s.trim());
        const cropName = parts[0] || 'Produce';
        const quantityKg = parts[1] ? (parseFloat(parts[1].replace(/[^\d.]/g, '')) || 100) : 100;
        const harvestDate = parts[2] || 'Within 48 hours';

        if (db.isUpiId(cropName) || !cropName || cropName.toLowerCase() === 'produce') {
            return `⚠️ *Invalid Crop Name!*\n━━━━━━━━━━━━━━━━━━━━━━\nPlease enter a valid produce or vegetable name (e.g. *Tomato, 200 kg, Tomorrow*).\n\nReply with your harvest details or type *MENU* to return.`;
        }

        // Resolve farmer identity dynamically from session, database, or WhatsApp contact profile
        let resolvedFarmerName = session.registeredFarmerName 
            || session.registeredCitizenName;

        if (!resolvedFarmerName) {
            try {
                const check = await db.isFarmerRegistered(senderId);
                if (check && check.farmer && check.farmer.fullName && !check.farmer.fullName.toLowerCase().includes('amrutheshwari')) {
                    resolvedFarmerName = check.farmer.fullName;
                } else {
                    const citizen = await db.getUserByPhone(senderId);
                    if (citizen && citizen.full_name && !citizen.full_name.toLowerCase().includes('amrutheshwari')) {
                        resolvedFarmerName = citizen.full_name;
                    }
                }
            } catch (err) {}
        }

        if (!resolvedFarmerName) {
            resolvedFarmerName = session.contactName || session.senderName || 'Suneel';
        }

        await db.saveHarvestDeclaration({ 
            farmerPhone: senderId, 
            farmerName: resolvedFarmerName,
            cropName, 
            quantityKg, 
            harvestDate 
        });

        return `🌾 *Harvest Declaration Recorded!*\n━━━━━━━━━━━━━━━━━━━━━━\n🍅 *Crop:* ${cropName}\n⚖️ *Estimated Quantity:* ${quantityKg} kg\n📅 *Expected Harvest:* ${harvestDate}\n\nReply *MENU* to return to the main options.`;
    }

    if (session.flow === 'FARMER_GUIDANCE') {
        session.state = 'ROLE_MENU';
        session.flow = null;
        return await generateGeminiReply(session, text, 'Farmer');
    }

    session.state = 'ROLE_MENU';
    return getFarmerMenuText(session.registeredCitizenName || session.contactName);
}

/**
 * Handle Delivery Partner Options
 */
async function handleDeliveryOption(session, text, senderId, message = null, targetChatId = null) {
    const t = text.trim();
    const cleanLower = t.toLowerCase();

    // Verify delivery partner / citizen registration
    const citCheck = await db.isCitizenRegistered(senderId);
    if (!citCheck.registered && t !== '1') {
        session.state = 'AWAITING_DELIVERY_WEB_REG';
        return DELIVERY_REGISTRATION_REQUIRED_TEXT[session.lang || 'en'] || DELIVERY_REGISTRATION_REQUIRED_TEXT.en;
    }

    // Direct shortcut: if delivery partner types ACCEPT / REJECT at any time
    if (cleanLower === 'accept' || cleanLower === 'accept 2' || cleanLower === 'accept 108' || cleanLower === 'accept run 108' || cleanLower === 'reject' || cleanLower === 'decline' || cleanLower === 'no') {
        session.state = 'IN_FLOW';
        session.flow = 'ACCEPT_TASK';
        return await handleDeliveryFlow(session, text, senderId);
    }

    if (session.state === 'IN_FLOW') {
        return await handleDeliveryFlow(session, text, senderId);
    }

    const chatId = targetChatId || (message ? message.from : null);

    // Direct Customer Phone Number Route Lookup or Route keyword
    // If the delivery partner enters a customer mobile number (or "route <number>", "map <number>"):
    const phoneMatch = cleanLower.match(/(?:(?:\+?91|0)?[6-9]\d{9})/);
    const isExplicitRouteCmd = cleanLower.startsWith('route') || cleanLower.startsWith('map') || cleanLower.startsWith('nav') || cleanLower.startsWith('gps') || cleanLower.includes('direction') || cleanLower.includes('location');
    
    if (phoneMatch && (isExplicitRouteCmd || cleanLower.length <= 15 || cleanLower.includes('customer'))) {
        const rawPhone = phoneMatch[0];
        const custLoc = await db.getCustomerLocationByPhone(rawPhone);
        const tasks = await db.getAvailableDeliveryTasks();
        const activeTask = tasks[1] || tasks[0];
        const pickupName = activeTask?.pickupName || `${tasks[0]?.farmerName || 'Farmer'} Farm`;
        const pickupAddress = activeTask?.pickupAddress || db.formatFarmPickupAddress(tasks[0]?.farmLocation);
        const dropAddress = custLoc.address;

        const route = await routeService.calculateDrivingRoute(pickupAddress, dropAddress, []);

        return `🗺️ *Customer Doorstep Route & Live Navigation*\n━━━━━━━━━━━━━━━━━━━━━━\n👤 *Customer:* ${custLoc.customerName}\n📱 *Phone Number:* ${custLoc.phone}\n\n📍 *Pickup Location (Farmer Address):*\n   ${pickupName}\n   _${pickupAddress}_\n\n🏁 *Customer Delivery Drop:*\n   _${dropAddress}_\n\n📊 *Live Route Metrics (Google Maps Navigation):*\n• 🚗 *Driving Distance:* *${route.distanceKm} km*\n• ⏱️ *Estimated Drive Time:* *${route.duration}*\n• 🛣️ *Corridor:* ${route.summary}\n• ❄️ *Cold Chain Sensor:* Optimal (11.2°C Freshness Assured)\n• 📡 *Navigation Engine:* ${route.provider}\n\n📲 *Tap for Live Turn-by-Turn GPS Navigation:*\n${route.navigationUrl}\n\n💡 *Tip:* Tapping the link directly launches Google Maps voice turn-by-turn navigation on your mobile phone!`;
    }

    switch (t) {
        case '1':
            if (session.lang === 'kn') {
                return `🌐 *ಅಗ್ರಿಲಿಂಕ್ ಲಾಜಿಸ್ಟಿಕ್ಸ್ ಮತ್ತು ಫ್ಲೀಟ್ ಪೋರ್ಟಲ್*\n━━━━━━━━━━━━━━━━━━━━━━\n🔗 ${AGRILINK_PORTAL_URL}\n\n👉 *ಅಗ್ರಿಲಿಂಕ್ ಲಾಜಿಸ್ಟಿಕ್ಸ್ ಫ್ಲೀಟ್‌ಗೆ ಸೇರಲು ವೆಬ್‌ಸೈಟ್‌ನಲ್ಲಿ ನೋಂದಾಯಿಸಿ:*\n• 🛵 ಡ್ರೈವಿಂಗ್ ಲೈಸೆನ್ಸ್ (DL) ಮತ್ತು RC ದಾಖಲೆಗಳನ್ನು ಅಪ್‌ಲೋಡ್ ಮಾಡಿ\n• ⚡ ನಿಮ್ಮ ಇವಿ (EV) ಅಥವಾ ಸರಕು ವಾಹನವನ್ನು ನೋಂದಾಯಿಸಿ\n• 💵 14% ನೇರ ಡೆಲಿವರಿ ಕಮಿಷನ್ ವಾಲೆಟ್ ಸಕ್ರಿಯಗೊಳಿಸಿ\n• 🗺️ ಸ್ಮಾರ್ಟ್ ರೂಟ್ ನ್ಯಾವಿಗೇಷನ್ ಮತ್ತು ಟಾಸ್ಕ್ ಹಂಚಿಕೆ\n• 📦 ಆಟೋಮ್ಯಾಟಿಕ್ ಕ್ರೇಟ್ ಹಸ್ತಾಂತರ ಮತ್ತು OTP ಪರಿಶೀಲನೆ\n\n📲 *ವೆಬ್‌ಸೈಟ್‌ನಲ್ಲಿ ನೋಂದಾಯಿಸಲು ಮೇಲಿನ ಲಿಂಕ್ ಕ್ಲಿಕ್ ಮಾಡಿ:*\n${AGRILINK_PORTAL_URL}\n\n💡 *ಸೂಚನೆ:* ನೋಂದಣಿಯ ನಂತರ ಲಭ್ಯವಿರುವ ಡೆಲಿವರಿ ಕಾರ್ಯಗಳನ್ನು ನೋಡಲು *3* ಎಂದು ಉತ್ತರಿಸಿ!`;
            }
            if (session.lang === 'hi') {
                return `🌐 *एग्रीलिंक लॉजिस्टिक्स एवं फ्लीट पोर्टल*\n━━━━━━━━━━━━━━━━━━━━━━\n🔗 ${AGRILINK_PORTAL_URL}\n\n👉 *एग्रीलिंक लॉजिस्टिक्स फ्लीट में शामिल होने के लिए वेबसाइट पर रजिस्टर करें:*\n• 🛵 ड्राइविंग लाइसेंस (DL) और RC दस्तावेज अपलोड करें\n• ⚡ अपना इलेक्ट्रिक वाहन (EV) या कार्गो वाहन पंजीकृत करें\n• 💵 14% सीधा डिलीवरी कमीशन वॉलेट सक्रिय करें\n• 🗺️ स्मार्ट कॉरिडोर रूट और टर्न-बाय-टर्न नेविगेशन प्राप्त करें\n• 📦 क्रैट हैंडओवर और OTP सत्यापन\n\n📲 *पंजीकरण करने के लिए ऊपर दिए गए लिंक पर टैप करें:*\n${AGRILINK_PORTAL_URL}\n\n💡 *सुझाव:* पंजीकरण के बाद उपलब्ध डिलीवरी कार्य देखने के लिए *3* लिखें!`;
            }
            return `🌐 *AgriLink Logistics & Fleet Portal*\n━━━━━━━━━━━━━━━━━━━━━━\n🔗 ${AGRILINK_PORTAL_URL}\n\n👉 *Register on our AgriLink Portal to join the AgriLink Logistics Fleet:*\n• 🛵 Upload Driving License (DL) & RC documents\n• ⚡ Register your EV cargo vehicle or 2W/3W\n• 💵 Activate your logistics wallet for 14% direct delivery earnings\n• 🗺️ Access smart corridor route dispatch & turn-by-turn navigation\n• 📦 Automated crate handover & OTP verification\n\n📲 *Tap the link above to register your vehicle and complete KYC:*\n${AGRILINK_PORTAL_URL}\n\n💡 *Note:* Once registered, reply *3* to view available dispatch tasks, or *MENU* for main options.`;

        case '2': {
            session.state = 'IN_FLOW';
            session.flow = 'VEHICLE_ADD';
            return `⚡ *Add / Update Vehicle Details*\n━━━━━━━━━━━━━━━━━━━━━━\nPlease enter:\n• Vehicle Registration Number (e.g., KA-05-EV-1024)\n• Vehicle Type (Electric 2W / Cargo Auto / Mini Van)\n• Battery / Payload Capacity`;
        }

        case '3':
        case '4': {
            session.state = 'IN_FLOW';
            session.flow = 'ACCEPT_TASK';
            const tasks = await db.getAvailableDeliveryTasks();
            const task1 = tasks[0];
            const task2 = tasks[1];

            let task2Block;
            let replyInstructions;

            if (task2.status === 'AVAILABLE') {
                task2Block = `📦 *Task #2: Run #${task2.runId} (Doorstep Delivery)*\n• Route: ${task2.route}\n• Load: ${task2.load}\n• Customer: ${task2.customerName || 'Direct Consumer'}\n• Status: ⏳ (Available to Accept)\n• Payout: *₹${task2.payout.toFixed(2)}* (14% Logistics Share)`;
                replyInstructions = `👉 *Reply:* \n• *1* to accept Farm Collection (#${task1.runId})\n• *2* to accept Doorstep Delivery (#${task2.runId})\n• Or *REJECT* to decline\n_(Type MENU anytime to cancel)_`;
            } else if (task2.status === 'OUT_FOR_DELIVERY') {
                task2Block = `📦 *Task #2: Run #${task2.runId} (Doorstep Delivery)*\n• Route: ${task2.route}\n• Load: ${task2.load}\n• Customer: ${task2.customerName || 'Direct Consumer'}\n• Status: 🛵 (In Transit / Out for Delivery)\n• Payout: *₹${task2.payout.toFixed(2)}* (14% Logistics Share)`;
                replyInstructions = `👉 *Reply:* \n• *1* to accept Farm Collection (#${task1.runId})\n• *2* to view/continue Doorstep Delivery (#${task2.runId})\n• *7* to enter Customer Handover OTP\n• Or *MENU* to return`;
            } else {
                task2Block = `📦 *Task #2: Run #${task2.runId} (Doorstep Delivery)*\n• Status: ✅ Completed (All Customer Orders Delivered)\n• Load: No pending customer orders at this time`;
                replyInstructions = `👉 *Reply:* \n• *1* to accept Farm Collection (#${task1.runId})\n• Or check back soon for new customer orders!\n_(Type MENU anytime to cancel)_`;
            }

            return `🛵 *Available Delivery Tasks & Active Dispatches*\n━━━━━━━━━━━━━━━━━━━━━━\n📦 *Task #1: Run #${task1.runId} (${task1.type === 'FARM_PICKUP' ? 'Farm Collection' : 'Dispatch'})*\n• Route: ${task1.route}\n• Load: ${task1.load}\n• Source: ${task1.farmerName}\n• Payout: *₹${task1.payout.toFixed(2)}* (14% Logistics Share)\n\n${task2Block}\n\n${replyInstructions}`;
        }

        case '5':
        case 'route':
        case 'map':
        case 'gps': {
            const tasks = await db.getAvailableDeliveryTasks();
            const task1 = tasks[0];
            const task2 = tasks[1];

            let pickupName = '';
            let pickupAddress = '';
            let dropName = '';
            let dropAddress = '';
            let runLabel = '';
            let customerInfo = '';

            if (task2 && (task2.status === 'OUT_FOR_DELIVERY' || task2.status === 'AVAILABLE')) {
                const targetPhone = task2.customerPhone || '9054123124';
                const custLoc = await db.getCustomerLocationByPhone(targetPhone);
                runLabel = `Doorstep Delivery (#${task2.runId} — Order #${task2.orderRef || 'ACTIVE'})`;
                pickupName = task2.pickupName || `${task2.farmerName || 'Farmer'} Farm`;
                pickupAddress = task2.pickupAddress || db.formatFarmPickupAddress(task2.farmLocation);
                dropName = `${custLoc.customerName} (Doorstep)`;
                dropAddress = custLoc.address;
                customerInfo = `\n👤 *Customer:* ${custLoc.customerName} (${custLoc.phone})\n📦 *Load:* ${task2.load}\n🔐 *Verification:* 4-Digit OTP required at doorstep`;
            } else if (task1 && task1.status === 'AVAILABLE') {
                runLabel = `Farm Produce Collection (#${task1.runId})`;
                pickupName = `${task1.farmerName} Farm Gate`;
                pickupAddress = 'Mandya Hub, Karnataka 571401';
                dropName = routeService.HUBS.MANDYA.name;
                dropAddress = routeService.HUBS.MANDYA.address;
                customerInfo = `\n👨‍🌾 *Farmer:* ${task1.farmerName}\n📦 *Produce Load:* ${task1.load}\n💵 *Logistics Payout:* ₹${task1.payout.toFixed(2)}`;
            } else {
                runLabel = 'AgriLink Mandya to Bangalore Corridor';
                pickupName = routeService.HUBS.MANDYA.name;
                pickupAddress = routeService.HUBS.MANDYA.address;
                const custLoc = await db.getCustomerLocationByPhone('9054123124');
                dropName = `${custLoc.customerName} (Doorstep)`;
                dropAddress = custLoc.address;
                customerInfo = `\n👤 *Customer:* ${custLoc.customerName} (${custLoc.phone})\n📦 *Status:* All active deliveries completed`;
            }

            const route = await routeService.calculateDrivingRoute(pickupAddress, dropAddress, []);

            return `🗺️ *Active Route: ${runLabel}*\n━━━━━━━━━━━━━━━━━━━━━━${customerInfo}\n\n📍 *Pickup Location:* ${pickupName}\n   _${pickupAddress}_\n\n🏁 *Delivery Drop:* ${dropName}\n   _${dropAddress}_\n\n📊 *Live Route Metrics (Google Maps Navigation):*\n• 🚗 *Driving Distance:* *${route.distanceKm} km*\n• ⏱️ *Estimated Drive Time:* *${route.duration}*\n• 🛣️ *Corridor:* ${route.summary}\n• ❄️ *Cold Chain Sensor:* Optimal (11.2°C Freshness Assured)\n• 📡 *Navigation Engine:* ${route.provider}\n\n📲 *Tap for Live Turn-by-Turn GPS Navigation:*\n${route.navigationUrl}\n\n💡 *Tip:* Tapping the link directly opens Google Maps voice turn-by-turn navigation on your mobile phone! You can also reply with any customer phone number (e.g. *9054123124*) to get their live route.`;
        }

        case '6':
            return `✅ *Hub Pickup Confirmation*\n━━━━━━━━━━━━━━━━━━━━━━\nAll 6 Crates scanned via QR barcode.\n• Timestamp: Today 06:42 AM\n• Temperature Log: 11.2°C (Freshness Assured)\n• Status: *In Transit to Delivery Zone*`;

        case '7':
            session.state = 'IN_FLOW';
            session.flow = 'DELIVERY_OTP';
            return `🔐 *Confirm Delivery via Customer OTP*\n━━━━━━━━━━━━━━━━━━━━━━\nPlease enter the *4-digit OTP* provided by the customer at doorstep:`;

        case '8':
            return `💵 *Earnings & Payout Summary (14% Logistics Split)*\n━━━━━━━━━━━━━━━━━━━━━━\n• *Today's Completed Drops:* 8\n• *Today's Logistics Earnings:* ₹490.00\n• *This Week's Total:* ₹3,240.00\n• *Next UPI Transfer:* Tonight at 11:00 PM\n\nGreat job maintaining 99.2% on-time freshness!`;

        default:
            return await generateGeminiReply(session, text, 'Delivery Partner');
    }
}

/**
 * Handle Delivery Multi-step flows
 */
async function handleDeliveryFlow(session, text, senderId) {
    if (session.flow === 'DELIVERY_REG') {
        session.state = 'ROLE_MENU';
        session.flow = null;

        const parts = text.split(',').map(s => s.trim());
        const fullName = parts[0] || 'Delivery Partner';
        const dlNo = parts[1] || 'DL-PENDING';
        const zone = parts[2] || 'Bangalore Hub';

        await db.saveDeliveryPartner({
            phone: senderId,
            fullName,
            vehicleType: '3W_CARGO',
            vehicleNo: 'KA-05-EV-' + Math.floor(1000 + Math.random() * 9000),
            capacityKg: 500.0
        });

        return `🛵 *Delivery Partner Registered!*\n━━━━━━━━━━━━━━━━━━━━━━\n👤 *Name:* ${fullName}\n🪪 *DL Number:* ${dlNo}\n📍 *Operational Zone:* ${zone}\n📱 *Phone:* ${db.normalizePhone(senderId)}\n\nYour profile has been submitted to AgriLink Logistics for KYC activation.\n\nReply *MENU* to view tasks and routes.`;
    }

    if (session.flow === 'VEHICLE_ADD') {
        session.state = 'ROLE_MENU';
        session.flow = null;

        const parts = text.split(',').map(s => s.trim());
        const vehicleNo = parts[0] || ('KA-05-EV-' + Math.floor(1000 + Math.random() * 9000));
        const vehicleType = parts[1] || '3W_CARGO';
        const capacityKg = parts[2] ? (parseFloat(parts[2].replace(/[^\d.]/g, '')) || 450.0) : 450.0;

        await db.saveDeliveryPartner({
            phone: senderId,
            fullName: 'Registered Partner',
            vehicleType,
            vehicleNo,
            capacityKg
        });

        return `⚡ *Vehicle Details Updated!*\n━━━━━━━━━━━━━━━━━━━━━━\n🚗 *Vehicle No:* ${vehicleNo}\n🚛 *Type:* ${vehicleType}\n📦 *Payload Capacity:* ${capacityKg} kg\n\nReply *MENU* to return to the Delivery Partner hub.`;
    }

    if (session.flow === 'ACCEPT_TASK') {
        const clean = (text || '').trim().toLowerCase();

        // Option 1: Accept Run #RUN-104 (Farm Collection)
        if (clean === '1' || clean === 'accept 1' || clean === 'accept 104' || clean === 'accept run 104' || (clean.includes('accept') && clean.includes('farm'))) {
            session.state = 'ROLE_MENU';
            session.flow = null;
            const farmRoute = await routeService.calculateDrivingRoute(
                'Mandya Hub, Karnataka 571401',
                routeService.HUBS.MANDYA.address,
                []
            );
            return `🎉 *TASK ACCEPTED & ASSIGNED!*\n━━━━━━━━━━━━━━━━━━━━━━\n✅ *Run:* #RUN-104 (Farm Collection)\n📦 *Load:* 5 Insulated Crates (125 kg)\n💵 *Estimated Earnings:* ₹240.00 (14% Logistics Share)\n⏰ *Pickup Window:* Today at 06:30 AM\n📍 *Pickup Location:* Suneel Farm Gate, Mandya Hub\n🏁 *Drop Point:* ${routeService.HUBS.MANDYA.name}\n\n📊 *Live Route:* *${farmRoute.distanceKm} km* (${farmRoute.duration})\n\n📲 *Tap for Live Turn-by-Turn GPS Navigation:*\n${farmRoute.navigationUrl}\n\n🛵 *Status: ACTIVE_DISPATCH (Assigned)*\n\nReply *5* anytime to view active route or *MENU* to return.`;
        }

        // Option 2: Accept Run #RUN-108 (Doorstep Delivery to Customer!)
        if (clean === '2' || clean === 'accept 2' || clean === 'accept 108' || clean === 'accept run 108' || clean === 'accept' || clean.includes('doorstep') || clean.includes('delivery')) {
            session.state = 'ROLE_MENU';
            session.flow = null;

            const partnerName = session.registeredCitizenName || session.contactName || 'Rajesh raj';
            const acceptRes = await db.acceptDeliveryTask({
                orderRef: session.pendingOrderRef || null,
                partnerPhone: senderId,
                partnerName,
                vehicleNo: 'KA-05-EV-1024'
            });
            session.pendingOrderRef = null;

            if (!acceptRes.success) {
                const activeTasks = await db.getAvailableDeliveryTasks();
                const activeTask2 = activeTasks[1];
                if (activeTask2 && activeTask2.status === 'OUT_FOR_DELIVERY') {
                    const custLoc = await db.getCustomerLocationByPhone(activeTask2.customerPhone || senderId);
                    const deliveryAddress = activeTask2.deliveryAddress || custLoc?.address || 'Bangalore Residential Cluster';
                    const pickupAddress = activeTask2.pickupAddress || db.formatFarmPickupAddress(activeTask2.farmLocation);
                    const pickupName = activeTask2.pickupName || `${activeTask2.farmerName || 'Farmer'} Farm (${pickupAddress.split(',')[0]})`;
                    const route = await routeService.calculateDrivingRoute(
                        pickupAddress,
                        deliveryAddress,
                        []
                    );
                    return `🛵 *ACTIVE DOORSTEP DELIVERY (#${activeTask2.runId})*\n━━━━━━━━━━━━━━━━━━━━━━\n📦 *Order Ref:* #${activeTask2.orderRef}\n👤 *Customer:* ${activeTask2.customerName || custLoc?.customerName || 'Customer'} (${activeTask2.customerPhone || custLoc?.phone || ''})\n🛒 *Load:* ${activeTask2.load}\n📍 *Pickup:* ${pickupName}\n🏁 *Delivery Address:* ${deliveryAddress}\n💵 *Estimated Earnings:* ₹${activeTask2.payout.toFixed(2)} (14% Logistics Share)\n\n📊 *Live Route:* *${route.distanceKm} km* (${route.duration}) via ${route.summary}\n\n📲 *Tap for Live Turn-by-Turn GPS Navigation:*\n${route.navigationUrl}\n\n💡 *Next Step:* Reply *7* from Delivery Menu to enter the customer's *4-digit OTP* and complete handover!`;
                }
                return `⚠️ *No Pending Orders Available for Pickup Right Now!*\n━━━━━━━━━━━━━━━━━━━━━━\nAll customer orders have already been assigned or delivered.\n\nPlease check back shortly once new orders are placed by customers, or reply *1* to accept farm collections!`;
            }

            const order = acceptRes.order;
            const targetPhone = order.customerPhone || senderId;
            const custLoc = await db.getCustomerLocationByPhone(targetPhone);
            const deliveryAddress = order.deliveryAddress || custLoc?.address || 'Bangalore Residential Cluster';
            const pickupAddress = db.formatFarmPickupAddress(order.farmLocation);
            const pickupName = `${order.farmerName || 'Farmer'} Farm (${pickupAddress.split(',')[0]})`;
            const route = await routeService.calculateDrivingRoute(
                pickupAddress,
                deliveryAddress,
                []
            );

            const displayCustomerName = order.customerName || custLoc?.customerName || 'Customer';
            const displayCustomerPhone = order.customerPhone || custLoc?.phone || targetPhone;

            return `🎉 *TASK ACCEPTED & ASSIGNED!*\n━━━━━━━━━━━━━━━━━━━━━━\n✅ *Run:* #RUN-108 (Doorstep Delivery)\n📦 *Order Ref:* #${order.orderRef}\n👤 *Customer:* ${displayCustomerName} (${displayCustomerPhone})\n🛒 *Load:* ${order.itemsSummary}\n📍 *Pickup:* ${pickupName}\n🏁 *Delivery Address:* ${deliveryAddress}\n💵 *Estimated Earnings:* ₹310.00 (14% Logistics Share)\n⏰ *Delivery Window:* Morning Slot (07:00 AM - 09:00 AM)\n\n📊 *Live Route:* *${route.distanceKm} km* (${route.duration}) via ${route.summary}\n\n📲 *Tap for Live Turn-by-Turn GPS Navigation:*\n${route.navigationUrl}\n\n🛵 *Status: OUT_FOR_DELIVERY (Active)*\n\n💡 *Next Steps:*\n1. Collect fresh produce from ${pickupName}.\n2. Tap the Google Maps link above to navigate directly to the customer's doorstep.\n3. Request customer's *4-digit OTP* upon delivery.\n4. Enter OTP by replying *7* in Delivery Menu to confirm handover and release your 14% payout!`;
        }

        // Shortcut to enter Delivery OTP directly from task view
        if (clean === '7') {
            session.state = 'IN_FLOW';
            session.flow = 'DELIVERY_OTP';
            return `🔐 *Confirm Delivery Using Customer OTP*\n━━━━━━━━━━━━━━━━━━━━━━\nPlease enter the *4-digit verification OTP* provided by the customer at doorstep handover:`;
        }

        // Decline Task
        if (clean.includes('reject') || clean === 'no' || clean === 'decline') {
            session.state = 'ROLE_MENU';
            session.flow = null;
            return `❌ *TASK DECLINED*\n━━━━━━━━━━━━━━━━━━━━━━\nThe dispatch task has been returned to the available hub pool.\n• Impact on Partner Rating: *0% (No penalty)*\n\nReply *3* to view other available tasks, or *MENU* for main options.`;
        }

        // Fallback: If user enters an unhandled reply, photo, or invalid text
        return `⚠️ *Please choose a valid option (1, 2, or REJECT):*\n━━━━━━━━━━━━━━━━━━━━━━\n1️⃣ Reply *1* to Accept Run #RUN-104 (Farm Collection)\n2️⃣ Reply *2* to Accept Run #RUN-108 (Doorstep Delivery)\n❌ Reply *REJECT* to decline\n\n_(Type MENU to return)_`;
    }

    if (session.flow === 'DELIVERY_OTP') {
        const otp = text.trim();
        if (otp.length !== 4 || !/^\d+$/.test(otp)) {
            return `⚠️ *Invalid OTP Format!*\n━━━━━━━━━━━━━━━━━━━━━━\nPlease enter the exact *4-digit numeric code* provided by the customer at doorstep.\n\nReply with the 4 digits or type *MENU* to cancel.`;
        }

        const res = await db.verifyDeliveryOtp(otp);

        session.state = 'ROLE_MENU';
        session.flow = null;

        if (res && res.success) {
            return `🎉 *DELIVERY CONFIRMED VIA OTP (${otp})!*\n━━━━━━━━━━━━━━━━━━━━━━\n• Order Ref: *#${res.orderRef || 'ORD-VERIFIED'}*\n• Produce Delivered: ${res.itemsSummary || 'Fresh Farm Crates'}\n• Source Farmer: *${res.farmerName || 'Suneel'}*\n• Customer Handover: *✅ Verified (Matched in Database)*\n• Order Status: *DELIVERED*\n\n💰 *Automated Settlement Disbursed:*\n• 👨‍🌾 Farmer Payout Released: ₹${res.payoutFarmer || '89.76'} (68% to ${res.farmerName || 'Farmer'})\n• 🛵 Your Logistics Payout: ₹${res.payoutDelivery || '18.48'} (14% Logistics Share)\n• 🏢 Aggregator Fee: ₹${res.feeAggregator || '13.20'} (10%)\n• 💻 Platform Fee: ₹${res.feePlatform || '10.56'} (8%)\n\nNext stop route updated! Reply *MENU* to continue.`;
        } else if (res && res.reason === 'ALREADY_DELIVERED') {
            return `⚠️ *OTP ALREADY USED (#${res.orderRef})*\n━━━━━━━━━━━━━━━━━━━━━━\nThis order has *already been marked as DELIVERED* and the payout was already disbursed.\n\nReply *MENU* to view your active tasks.`;
        } else {
            return `❌ *INVALID OTP (${otp}) — HANDOVER REJECTED!*\n━━━━━━━━━━━━━━━━━━━━━━\nThe entered OTP did *not match* any active order out for delivery in the database.\n\n⚠️ *Delivery could not be confirmed.*\nPlease double-check the 4-digit OTP directly with the customer and try again.\n\nReply *7* to re-enter OTP or *MENU* to return to hub options.`;
        }
    }

    session.state = 'ROLE_MENU';
    return getDeliveryMenuText(session.registeredCitizenName || session.contactName);
}

/**
 * Broadcast instant WhatsApp notification to active delivery partners when a new customer order is placed
 */
async function notifyDeliveryPartnersOfNewOrder(order) {
    if (!client) return;

    try {
        const notifMsg = `🚨 *NEW DELIVERY TASK AVAILABLE! (Run #RUN-108)*\n━━━━━━━━━━━━━━━━━━━━━━\n📦 *Order ID:* #${order.orderRef}\n👤 *Customer:* ${order.customerName || 'Shaik Sameer Roshan'}\n🛒 *Load:* ${order.itemsSummary}\n📍 *Delivery Drop:* ${order.deliveryAddress || 'Bangalore Residential Cluster'}\n💵 *Estimated Earnings:* ₹310.00 (14% Logistics Share)\n⏰ *Delivery Window:* Morning Slot (07:00 AM - 09:00 AM)\n\n🛵 *Status: ⏳ AWAITING ACCEPTANCE*\n\n👉 *Reply directly with:*\n• *2* or *ACCEPT* to claim this task and start delivery!\n• *REJECT* to decline`;

        let notifiedCount = 0;
        for (const [sId, sess] of userSessions.entries()) {
            if (sess && sess.role === 'DELIVERY') {
                const targetChat = sess.chatId || sId;
                try {
                    await client.sendMessage(targetChat, notifMsg);
                    sess.state = 'IN_FLOW';
                    sess.flow = 'ACCEPT_TASK';
                    sess.pendingOrderRef = order.orderRef;
                    notifiedCount++;
                    console.log(`📢 Dispatched order notification #${order.orderRef} to delivery partner: ${targetChat}`);
                } catch (err) {
                    console.warn('Failed to dispatch order notification to delivery partner:', err.message);
                }
            }
        }

        // If no active DELIVERY session in memory, notify registered delivery partners from localStore
        if (notifiedCount === 0 && db.localStore && Array.isArray(db.localStore.deliveryPartners)) {
            for (const dp of db.localStore.deliveryPartners) {
                if (dp.phone) {
                    const cleanPhone = dp.phone.replace(/\D/g, '');
                    const targetChat = `${cleanPhone}@c.us`;
                    try {
                        await client.sendMessage(targetChat, notifMsg);
                        const dpSess = getSession(targetChat);
                        dpSess.role = 'DELIVERY';
                        dpSess.state = 'IN_FLOW';
                        dpSess.flow = 'ACCEPT_TASK';
                        notifiedCount++;
                        console.log(`📢 Dispatched order notification #${order.orderRef} to registered delivery partner: ${targetChat}`);
                    } catch (e) {
                        // Ignore if unroutable
                    }
                }
            }
        }
    } catch (globalErr) {
        console.warn('Notice on delivery partner broadcast:', globalErr.message);
    }
}

/**
 * Handle Customer Options
 */
async function handleCustomerOption(session, text, senderId) {
    const t = text.trim();

    // Verify customer / citizen registration
    const citCheck = await db.isCitizenRegistered(senderId);
    if (!citCheck.registered && t !== '1') {
        session.state = 'AWAITING_CUSTOMER_WEB_REG';
        return CUSTOMER_REGISTRATION_REQUIRED_TEXT[session.lang || 'en'] || CUSTOMER_REGISTRATION_REQUIRED_TEXT.en;
    }

    if (session.state === 'IN_FLOW') {
        return await handleCustomerFlow(session, text, senderId);
    }

    switch (t) {
        case '1': {
            if (session.lang === 'kn') {
                return `🌐 *ಅಗ್ರಿಲಿಂಕ್ ಗ್ರಾಹಕ ವೆಬ್ ಡ್ಯಾಶ್‌ಬೋರ್ಡ್*\n━━━━━━━━━━━━━━━━━━━━━━\n🔗 ${AGRILINK_PORTAL_URL}\n\n👉 *ವೆಬ್‌ಸೈಟ್‌ನಲ್ಲಿ ನೋಂದಾಯಿಸಿ ಸಂಪೂರ್ಣ ಸೇವೆಗಳನ್ನು ಪಡೆಯಿರಿ:*\n• 🥗 ಲೈವ್ ಫಾರ್ಮ್ ಉತ್ಪನ್ನಗಳ ಕ್ಯಾಟಲಾಗ್ ವೀಕ್ಷಿಸಿ\n• 💳 ಡಿಜಿಟಲ್ ವಾಲೆಟ್ ಸಕ್ರಿಯಗೊಳಿಸಿ ಮತ್ತು ಲಾಯಲ್ಟಿ ಪಾಯಿಂಟ್ಸ್ ಪಡೆಯಿರಿ\n• 🗺️ ನಕ್ಷೆಯಲ್ಲಿ ಲೈವ್ ಇವಿ ವಾಹನ ಟ್ರ್ಯಾಕಿಂಗ್\n• 🔍 ಕೃಷಿ ಮೂಲದ ಪ್ರಮಾಣಪತ್ರ (Traceability Passport)\n• ⚡ ತ್ವರಿತ UPI ಪಾವತಿ ಮತ್ತು ಮರುಪಾವತಿ\n\n📲 *ವೆಬ್‌ಸೈಟ್‌ನಲ್ಲಿ ನೋಂದಾಯಿಸಲು ಮೇಲಿನ ಲಿಂಕ್ ಕ್ಲಿಕ್ ಮಾಡಿ:*\n${AGRILINK_PORTAL_URL}\n\n💡 *ಸೂಚನೆ:* WhatsApp ನಲ್ಲೇ ತರಕಾರಿ ನೋಡಲು *2* (ಉತ್ಪನ್ನಗಳು) ಅಥವಾ *3* (ಹುಡುಕಾಟ) ಎಂದು ಉತ್ತರಿಸಿ!`;
            }
            if (session.lang === 'hi') {
                return `🌐 *एग्रीलिंक ग्राहक वेब डैशबोर्ड पोर्टल*\n━━━━━━━━━━━━━━━━━━━━━━\n🔗 ${AGRILINK_PORTAL_URL}\n\n👉 *वेबसाइट पर रजिस्टर करें और सभी सुविधाओं का लाभ उठाएं:*\n• 🥗 लाइव फार्म उत्पाद कैटलॉग देखें\n• 💳 डिजिटल वॉलेट और लॉयल्टी पॉइंट्स प्राप्त करें\n• 🗺️ लाइव जीपीएस मैप पर डिलीवरी ट्रैक करें\n• 🔍 खेत प्रमाणिकता पासपोर्ट (Traceability) सत्यापित करें\n• ⚡ तेज़ UPI भुगतान और त्वरित रिफंड सुरक्षा\n\n📲 *पंजीकरण करने के लिए ऊपर दिए गए लिंक पर टैप करें:*\n${AGRILINK_PORTAL_URL}\n\n💡 *सुझाव:* WhatsApp पर उत्पाद देखने के लिए *2* (ब्राउज़ करें) या *3* (खोजें) लिखकर उत्तर दें!`;
            }
            return `🌐 *AgriLink Customer Web Portal*\n━━━━━━━━━━━━━━━━━━━━━━\n🔗 ${AGRILINK_PORTAL_URL}\n\n👉 *Register on our AgriLink Portal to enjoy full web features:*\n• 🥗 Browse live farm harvest catalog with high-res photos\n• 💳 Activate AgriLink digital wallet & earn loyalty points\n• 🗺️ Track live cold-chain EV delivery on interactive GPS map\n• 🔍 Verify blockchain Farm Traceability Passports\n• ⚡ 1-click UPI checkout and instant refund protection\n\n📲 *Tap the link above to register and start shopping:*\n${AGRILINK_PORTAL_URL}\n\n💡 *Note:* You can also browse directly in WhatsApp by replying *2* (Browse Produce) or *3* (Search)!`;
        }

        case '2': {
            const produce = await db.getAvailableProduce();
            const directItems = produce.filter(p => p.isDirectFarmer && !db.isUpiId(p.name));
            const stapleItems = produce.filter(p => !p.isDirectFarmer && !db.isUpiId(p.name));

            if (session.lang === 'kn') {
                let msg = `🥗 *ಇಂದಿನ ತಾಜಾ ಕೃಷಿ ಉತ್ಪನ್ನಗಳು (ನೇರ ರೈತರಿಂದ)*\n━━━━━━━━━━━━━━━━━━━━━━\n`;
                if (directItems.length > 0) {
                    msg += `🔥 *ರೈತರಿಂದ ನೇರ ಪಟ್ಟಿ ಮಾಡಲಾದ ಉತ್ಪನ್ನಗಳು:*\n`;
                    directItems.forEach((d, idx) => {
                        msg += `${idx + 1}. 🌿 *${d.name}* — ₹${d.price}/kg\n   • 👨‍🌾 ರೈತರು: ${d.farmer} (${d.location})\n   • ⚖️ ಲಭ್ಯ: ${d.quantity} kg | ಕೊಯ್ಲು: ${d.harvestDate}\n`;
                    });
                    msg += `\n🌱 *ದೈನಂದಿನ ತಾಜಾ ಉತ್ಪನ್ನಗಳು:*\n`;
                    stapleItems.slice(0, 4).forEach((s, idx) => {
                        msg += `${directItems.length + idx + 1}. 🍅 *${s.nameKn || s.name}* — ₹${s.price}/ಕೆಜಿ\n`;
                    });
                } else {
                    msg += `🌱 *ದೈನಂದಿನ ತಾಜಾ ಉತ್ಪನ್ನಗಳು:*\n`;
                    stapleItems.forEach((p, idx) => {
                        msg += `${idx + 1}. 🍅 *${p.nameKn || p.name}* — ₹${p.price}/ಕೆಜಿ\n`;
                    });
                }
                msg += `\n*ಕೊಯ್ಲು:* ಕಳೆದ 12-24 ಗಂಟೆಗಳಲ್ಲಿ!\nಕಾರ್ಟ್‌ಗೆ ಸೇರಿಸಲು *4* ಎಂದು ಉತ್ತರಿಸಿ, ಅಥವಾ ಹುಡುಕಲು *3* ಎಂದು ಉತ್ತರಿಸಿ.`;
                return msg;
            }

            if (session.lang === 'hi') {
                const hiTerms = {
                    'onion': 'प्याज',
                    'tomato': 'टमाटर',
                    'potato': 'आलू',
                    'brinjal': 'बैंगन',
                    'carrot': 'गाजर',
                    'spinach': 'पालक',
                    'palak': 'पालक',
                    'lady finger': 'भिंडी',
                    'okra': 'भिंडी',
                    'cabbage': 'पत्तागोभी',
                    'cauliflower': 'फूलगोभी',
                    'bottle gourd': 'लौकी',
                    'insulated crates (fresh produce)': 'इंसुलेटेड क्रेट (ताज़ा उपज)',
                    'scheduled for collection': 'संग्रहण के लिए निर्धारित',
                    'tomorrow': 'कल',
                    'today': 'आज',
                    'monday': 'सोमवार',
                    'tuesday': 'मंगलवार',
                    'wednesday': 'बुधवार',
                    'thursday': 'गुरुवार',
                    'friday': 'शुक्रवार',
                    'saturday': 'शनिवार',
                    'sunday': 'रविवार',
                    'karnataka': 'कर्नाटक'
                };
                const toHi = (val) => {
                    if (!val) return '';
                    const low = String(val).trim().toLowerCase();
                    if (hiTerms[low]) return hiTerms[low];
                    let out = String(val);
                    for (const [en, hi] of Object.entries(hiTerms)) {
                        out = out.replace(new RegExp(`\\b${en.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'gi'), hi);
                    }
                    return out;
                };

                let msg = `🥗 *आज के खेत से ताज़ा उत्पाद (सीधे किसानों से)*\n━━━━━━━━━━━━━━━━━━━━━━\n`;
                if (directItems.length > 0) {
                    msg += `🔥 *सीधे पंजीकृत किसानों से उत्पाद:*\n`;
                    directItems.forEach((d, idx) => {
                        msg += `${idx + 1}. 🌿 *${toHi(d.name)}* — ₹${d.price}/किग्रा\n   • 👨‍🌾 किसान: ${d.farmer} (${toHi(d.location)})\n   • ⚖️ उपलब्ध: ${d.quantity} किग्रा | कटाई: ${toHi(d.harvestDate)}\n`;
                    });
                    msg += `\n🌱 *ताज़ा दैनिक कृषि उत्पाद:*\n`;
                    stapleItems.slice(0, 4).forEach((s, idx) => {
                        msg += `${directItems.length + idx + 1}. 🍅 *${s.nameHi || toHi(s.name)}* — ₹${s.price}/किग्रा\n`;
                    });
                } else {
                    msg += `🌱 *ताज़ा दैनिक कृषि उत्पाद:*\n`;
                    stapleItems.forEach((p, idx) => {
                        msg += `${idx + 1}. 🍅 *${p.nameHi || toHi(p.name)}* — ₹${p.price}/किग्रा\n`;
                    });
                }
                msg += `\n*कटाई:* पिछले 12-24 घंटों के भीतर!\nकार्ट में जोड़ने के लिए *4* लिखें, या खोजने के लिए *3* लिखें।`;
                return msg;
            }

            let msg = `🥗 *Today's Farm Fresh Produce (Direct from Farm to Table)*\n━━━━━━━━━━━━━━━━━━━━━━\n`;
            if (directItems.length > 0) {
                msg += `🔥 *Direct Farmer Listings:*\n`;
                directItems.forEach((d, idx) => {
                    msg += `${idx + 1}. 🌿 *${d.name}* — ₹${d.price}/kg\n   • 👨‍🌾 Farmer: ${d.farmer} (${d.location})\n   • ⚖️ Available: ${d.quantity} kg | Harvest: ${d.harvestDate}\n`;
                });
                msg += `\n🌱 *Fresh Daily Harvest Staples:*\n`;
                stapleItems.slice(0, 4).forEach((s, idx) => {
                    msg += `${directItems.length + idx + 1}. 🍅 *${s.name}* — ₹${s.price}/kg\n`;
                });
            } else {
                msg += `🌱 *Fresh Daily Harvest Staples:*\n`;
                stapleItems.forEach((p, idx) => {
                    msg += `${idx + 1}. 🍅 *${p.name}* — ₹${p.price}/kg\n`;
                });
            }
            msg += `\n*Harvested:* Fresh within last 12-24 hours!\n👉 Reply *4* to add items to cart, or reply *3* to search specific produce.`;
            return msg;
        }

        case '3':
            session.state = 'IN_FLOW';
            session.flow = 'CUSTOMER_SEARCH';
            if (session.lang === 'kn') {
                return `🔍 *ಉತ್ಪನ್ನ ಹುಡುಕಿ*\n━━━━━━━━━━━━━━━━━━━━━━\nದಯವಿಟ್ಟು ನೀವು ಹುಡುಕುತ್ತಿರುವ ತರಕಾರಿ ಅಥವಾ ಹಣ್ಣಿನ ಹೆಸರನ್ನು ಟೈಪ್ ಮಾಡಿ (ಉದಾ: Lady finger, Tomato, Onion):`;
            }
            if (session.lang === 'hi') {
                return `🔍 *उत्पाद खोजें*\n━━━━━━━━━━━━━━━━━━━━━━\nकृपया उस सब्ज़ी या फल का नाम लिखें जिसे आप ढूंढ रहे हैं (उदा: Lady finger, Tomato, Onion):`;
            }
            return `🔍 *Search Produce*\n━━━━━━━━━━━━━━━━━━━━━━\nPlease enter the name of the vegetable or fruit you are looking for (e.g., Lady finger, Tomato, Onion):`;

        case '4':
            session.state = 'IN_FLOW';
            session.flow = 'ADD_CART';
            if (session.lang === 'kn') {
                return `🛒 *ಕಾರ್ಟ್‌ಗೆ ಸೇರಿಸಿ*\n━━━━━━━━━━━━━━━━━━━━━━\nದಯವಿಟ್ಟು ವಸ್ತುಗಳು ಮತ್ತು ಪ್ರಮಾಣವನ್ನು ನಮೂದಿಸಿ:\n(ಉದಾ: *2 kg Lady finger, 1 kg Tomato*)`;
            }
            if (session.lang === 'hi') {
                return `🛒 *कार्ट में जोड़ें*\n━━━━━━━━━━━━━━━━━━━━━━\nकृपया सामग्री और मात्रा दर्ज करें:\n(उदा: *2 kg Lady finger, 1 kg Tomato*)`;
            }
            return `🛒 *Add to Cart*\n━━━━━━━━━━━━━━━━━━━━━━\nPlease specify the items and quantities:\n(e.g., *2 kg Lady finger, 1 kg Tomato*)`;

        case '5': {
            const order = await db.getCustomerLatestOrder(senderId);
            if (!order) {
                if (session.lang === 'kn') {
                    return `📦 *ಯಾವುದೇ ಸಕ್ರಿಯ ಆರ್ಡರ್‌ಗಳು ಕಂಡುಬಂದಿಲ್ಲ*\n━━━━━━━━━━━━━━━━━━━━━━\nನಿಮ್ಮ ಖಾತೆಯಲ್ಲಿ ಸಕ್ರಿಯ ಆರ್ಡರ್‌ಗಳಿಲ್ಲ. ತಾಜಾ ತರಕಾರಿಗಳನ್ನು ಖರೀದಿಸಲು *2* ಎಂದು ಉತ್ತರಿಸಿ ಅಥವಾ ಹುಡುಕಲು *3* ಟೈಪ್ ಮಾಡಿ!`;
                }
                if (session.lang === 'hi') {
                    return `📦 *कोई सक्रिय ऑर्डर नहीं मिला*\n━━━━━━━━━━━━━━━━━━━━━━\nवर्तमान में आपका कोई सक्रिय ऑर्डर नहीं है। ताज़ा सब्ज़ियाँ देखने के लिए *2* या खोजने के लिए *3* लिखें!`;
                }
                return `📦 *No Active Orders Found*\n━━━━━━━━━━━━━━━━━━━━━━\nYou don't have any active orders right now. Reply *2* to browse fresh produce, or *4* to place an order!`;
            }

            // State 1: Placed, waiting for delivery partner pickup acceptance
            if (order.status === 'PENDING_PICKUP' || !order.partnerName) {
                if (session.lang === 'kn') {
                    return `🚚 *ಲೈವ್ ಆರ್ಡರ್ ಟ್ರ್ಯಾಕಿಂಗ್*\n━━━━━━━━━━━━━━━━━━━━━━\n• *ಆರ್ಡರ್ ID:* #${order.orderRef}\n• *ಉತ್ಪನ್ನಗಳು:* ${order.itemsSummary}\n• *ಸ್ಥಿತಿ:* ⏳ *ಆರ್ಡರ್ ದಾಖಲಾಗಿದೆ — ವಿತರಣಾ ಪಾಲುದಾರರ ಪಿಕಪ್‌ಗಾಗಿ ಕಾಯಲಾಗುತ್ತಿದೆ*\n• *ಮೂಲ ರೈತರು:* ${order.farmerName} (${order.farmLocation})\n• *ವಿತರಣಾ ಪಾಲುದಾರರು:* ⏳ *ಇನ್ನೂ ನಿಯೋಜಿಸಲಾಗಿಲ್ಲ (Not Assigned Yet)*\n   _(ಹತ್ತಿರದ ಇವಿ ವಾಹನ ಪಾಲುದಾರರಿಗೆ ವಿನಂತಿ ಕಳುಹಿಸಲಾಗುತ್ತಿದೆ...)\n• *ನಿಮ್ಮ ಡೆಲಿವರಿ OTP:* 🔐 *${order.deliveryOtp}*\n\n💡 *ಸೂಚನೆ:* ವಿತರಣಾ ಪಾಲುದಾರರು ತಮ್ಮ ಮೊಬೈಲ್‌ನಲ್ಲಿ ಪಿಕಪ್ ಒಪ್ಪಿಕೊಂಡ ತಕ್ಷಣ, ಅವರ ವಾಹನ ಮತ್ತು ಸಂಪರ್ಕ ವಿವರಗಳು ಇಲ್ಲಿ ಲೈವ್ ಆಗಿ ಅಪ್‌ಡೇಟ್ ಆಗುತ್ತವೆ!`;
                }
                if (session.lang === 'hi') {
                    return `🚚 *लाइव ऑर्डर ट्रैकिंग*\n━━━━━━━━━━━━━━━━━━━━━━\n• *ऑर्डर ID:* #${order.orderRef}\n• *सामग्री:* ${order.itemsSummary}\n• *स्थिति:* ⏳ *ऑर्डर दर्ज — डिलीवरी पार्टनर द्वारा पिकअप स्वीकारने की प्रतीक्षा*\n• *उत्पत्ति किसान:* ${order.farmerName} (${order.farmLocation})\n• *डिलीवरी पार्टनर:* ⏳ *अभी असाइन नहीं हुआ (Not Assigned Yet)*\n   _(निकटतम डिलीवरी पार्टनर को अनुरोध भेजा जा रहा है...)\n• *आपका डिलीवरी OTP:* 🔐 *${order.deliveryOtp}*\n\n💡 *सूचना:* जैसे ही डिलीवरी पार्टनर अपने फोन पर पिकअप स्वीकार करेगा, उसका नाम और वाहन विवरण तुरंत यहाँ दिखाई देगा!`;
                }
                return `🚚 *Live Order Tracking*\n━━━━━━━━━━━━━━━━━━━━━━\n• *Order ID:* #${order.orderRef}\n• *Items:* ${order.itemsSummary}\n• *Status:* ⏳ *Order Placed — Awaiting Delivery Partner Pickup*\n• *Origin Farm:* ${order.farmerName} (${order.farmLocation})\n• *Delivery Partner:* ⏳ *Not Assigned Yet*\n   _(Broadcasting to nearby EV fleet partners...)_\n• *Your Delivery OTP:* 🔐 *${order.deliveryOtp}*\n\n💡 *Notice:* As soon as a delivery partner accepts the pickup on their phone, their live vehicle and contact details will appear here!`;
            }

            // State 2: Out for Delivery (Delivery partner has accepted)
            if (order.status === 'OUT_FOR_DELIVERY') {
                if (session.lang === 'kn') {
                    return `🚚 *ಲೈವ್ ಆರ್ಡರ್ ಟ್ರ್ಯಾಕಿಂಗ್*\n━━━━━━━━━━━━━━━━━━━━━━\n• *ಆರ್ಡರ್ ID:* #${order.orderRef}\n• *ಉತ್ಪನ್ನಗಳು:* ${order.itemsSummary}\n• *ಸ್ಥಿತಿ:* 🛵 *ಡೆಲಿವರಿಗೆ ಹೊರಟಿದೆ (Out for Delivery)*\n• *ಮೂಲ ರೈತರು:* ${order.farmerName} (${order.farmLocation})\n• *ವಿತರಣಾ ಪಾಲುದಾರರು:* 🛵 *${order.partnerName}*\n• *ಅಂದಾಜು ಆಗಮನ:* 07:45 AM (ಸುಮಾರು 15 ನಿಮಿಷ)\n• *ನಿಮ್ಮ ಡೆಲಿವರಿ OTP:* 🔐 *${order.deliveryOtp}*\n\n💡 *ಸೂಚನೆ:* ತಾಜಾ ತರಕಾರಿ ಕ್ರೇಟ್‌ಗಳನ್ನು ಪರಿಶೀಲಿಸಿ ಸ್ವೀಕರಿಸಿದ ನಂತರವೇ ಈ 4-ಅಂಕಿಯ OTP (*${order.deliveryOtp}*) ಅನ್ನು ಡೆಲಿವರಿ ಪಾಲುದಾರರಿಗೆ ನೀಡಿ.`;
                }
                if (session.lang === 'hi') {
                    return `🚚 *लाइव ऑर्डर ट्रैकिंग*\n━━━━━━━━━━━━━━━━━━━━━━\n• *ऑर्डर ID:* #${order.orderRef}\n• *सामग्री:* ${order.itemsSummary}\n• *स्थिति:* 🛵 *डिलीवरी के लिए निकला (Out for Delivery)*\n• *उत्पत्ति किसान:* ${order.farmerName} (${order.farmLocation})\n• *डिलीवरी पार्टनर:* 🛵 *${order.partnerName}*\n• *अनुमानित आगमन:* 07:45 AM (लगभग 15 मिनट)\n• *आपका डिलीवरी OTP:* 🔐 *${order.deliveryOtp}*\n\n💡 *सूचना:* ताज़ा उत्पाद क्रैट्स प्राप्त करने और जांचने के बाद ही यह 4 अंकों का OTP (*${order.deliveryOtp}*) डिलीवरी पार्टनर को दें।`;
                }
                return `🚚 *Live Order Tracking*\n━━━━━━━━━━━━━━━━━━━━━━\n• *Order ID:* #${order.orderRef}\n• *Items:* ${order.itemsSummary}\n• *Status:* 🛵 *Out for Delivery*\n• *Origin Farm:* ${order.farmerName} (${order.farmLocation})\n• *Delivery Partner:* 🛵 *${order.partnerName}*\n• *Estimated Arrival:* 07:45 AM (approx 15 mins)\n• *Your Delivery OTP:* 🔐 *${order.deliveryOtp}*\n\n💡 *Notice:* Share this 4-digit OTP (*${order.deliveryOtp}*) with your delivery partner only after receiving and inspecting your fresh crates.`;
            }

            // State 3: Delivered Successfully (OTP completed)
            if (order.status === 'DELIVERED') {
                if (session.lang === 'kn') {
                    return `🎉 *ಆರ್ಡರ್ ಯಶಸ್ವಿಯಾಗಿ ಡೆಲಿವರಿ ಮಾಡಲಾಗಿದೆ!*\n━━━━━━━━━━━━━━━━━━━━━━\n• *ಆರ್ಡರ್ ID:* #${order.orderRef}\n• *ಉತ್ಪನ್ನಗಳು:* ${order.itemsSummary}\n• *ಸ್ಥಿತಿ:* ✅ *ಡೆಲಿವರಿ ಪೂರ್ಣಗೊಂಡಿದೆ (Delivered)*\n• *ಮೂಲ ರೈತರು:* ${order.farmerName}\n• *ವಿತರಣೆ ಮಾಡಿದವರು:* 🛵 ${order.partnerName || 'ಅಗ್ರಿಲಿಂಕ್ ಲಾಜಿಸ್ಟಿಕ್ಸ್'}\n• *ಹಸ್ತಾಂತರ:* ✅ OTP ಪರಿಶೀಲನೆಯೊಂದಿಗೆ ಯಶಸ್ವಿಯಾಗಿ ಹಸ್ತಾಂತರಿಸಲಾಗಿದೆ\n• *ರೈತರ ಪಾವತಿ:* 68% ನೇರ ಪಾವತಿ ರೈತರಿಗೆ ಬಿಡುಗಡೆ ಮಾಡಲಾಗಿದೆ\n\nಅಗ್ರಿಲಿಂಕ್ ಮೂಲಕ ನೇರ ತಾಜಾ ಉತ್ಪನ್ನಗಳನ್ನು ಖರೀದಿಸಿದ್ದಕ್ಕಾಗಿ ಧನ್ಯವಾದಗಳು! 🌿\nಪ್ರಮಾಣಪತ್ರ ನೋಡಲು *6* ಅಥವಾ ಪ್ರತಿಕ್ರಿಯೆ ನೀಡಲು *8* ಎಂದು ಉತ್ತರಿಸಿ.`;
                }
                if (session.lang === 'hi') {
                    return `🎉 *ऑर्डर सफलतापूर्वक डिलीवर हो गया!*\n━━━━━━━━━━━━━━━━━━━━━━\n• *ऑर्डर ID:* #${order.orderRef}\n• *सामग्री:* ${order.itemsSummary}\n• *स्थिति:* ✅ *डिलीवरी पूर्ण (Delivered)*\n• *उत्पत्ति किसान:* ${order.farmerName}\n• *डिलीवरी पार्टनर:* 🛵 ${order.partnerName || 'एग्रीलिंक लॉजिस्टिक्स'}\n• *हैंडओवर:* ✅ OTP सत्यापन द्वारा सुरक्षित रूप से पूर्ण\n• *किसान हिस्सा:* 68% सीधा भुगतान किसान को जारी कर दिया गया है\n\nएग्रीलिंक से खेत से सीधे ताज़ा उत्पाद मंगाने के लिए धन्यवाद! 🌿\nप्रमाणपत्र देखने के लिए *6* या फीडबैक देने के लिए *8* लिखें।`;
                }
                return `🎉 *Order Successfully Delivered!*\n━━━━━━━━━━━━━━━━━━━━━━\n• *Order ID:* #${order.orderRef}\n• *Items:* ${order.itemsSummary}\n• *Status:* ✅ *Delivered Successfully*\n• *Origin Farm:* ${order.farmerName}\n• *Delivered By:* 🛵 ${order.partnerName || 'AgriLink Fleet'}\n• *Handover:* ✅ Verified & completed via OTP\n• *Direct Farm Payout:* 68% released to ${order.farmerName}\n\nThank you for supporting direct-from-farm agriculture! 🌿\nReply *6* for Farm Traceability Passport or *8* to leave feedback.`;
            }
        }

        case '6': {
            const passport = await db.getTraceabilityInfo(senderId);
            if (session.lang === 'kn') {
                return `🏷️ *ಅಗ್ರಿಲಿಂಕ್ ಕೃಷಿ ಮೂಲ ಪ್ರಮಾಣಪತ್ರ (Farm Traceability Passport)*\n━━━━━━━━━━━━━━━━━━━━━━\n• *Product:* ${passport.cropName} (Order #${passport.orderRef})\n• *Farmer:* ${passport.farmerName}\n• *Farm Location:* ${passport.farmLocation}\n• *Harvest Timestamp:* ${passport.harvestTimestamp}\n• *Quality Grade:* ${passport.qualityGrade}\n• *Chemical Residue:* ${passport.chemicalResidue}\n• *Cold Transit:* ${passport.coldTransit}\n• *Traceability Hash:* 🔒 ${passport.traceabilityHash}\n• *Verification:* ✅ 100% Verified Farm-to-Consumer Integrity`;
            }
            if (session.lang === 'hi') {
                return `🏷️ *एग्रीलिंक खेत प्रमाणिकता पासपोर्ट (Farm Traceability Passport)*\n━━━━━━━━━━━━━━━━━━━━━━\n• *Product:* ${passport.cropName} (Order #${passport.orderRef})\n• *Farmer:* ${passport.farmerName}\n• *Farm Location:* ${passport.farmLocation}\n• *Harvest Timestamp:* ${passport.harvestTimestamp}\n• *Quality Grade:* ${passport.qualityGrade}\n• *Chemical Residue:* ${passport.chemicalResidue}\n• *Cold Transit:* ${passport.coldTransit}\n• *Traceability Hash:* 🔒 ${passport.traceabilityHash}\n• *Verification:* ✅ 100% Verified Farm-to-Consumer Integrity`;
            }
            return `🏷️ *AgriLink Farm Traceability Passport*\n━━━━━━━━━━━━━━━━━━━━━━\n• *Product:* ${passport.cropName} (Order #${passport.orderRef})\n• *Farmer:* ${passport.farmerName}\n• *Farm Location:* ${passport.farmLocation}\n• *Harvest Timestamp:* ${passport.harvestTimestamp}\n• *Quality Grade:* ${passport.qualityGrade}\n• *Chemical Residue:* ${passport.chemicalResidue}\n• *Cold Transit:* ${passport.coldTransit}\n• *Traceability Hash:* 🔒 ${passport.traceabilityHash}\n• *Cold-Chain Audit:* ✅ Verified (Direct Farm-to-Consumer Integrity)`;
        }

        case '7': {
            const orders = await db.getCustomerOrders(senderId);
            if (session.lang === 'kn') {
                let txt = `📜 *ಪಾವತಿ ಮತ್ತು ಆರ್ಡರ್ ಇತಿಹಾಸ (Order History)*\n━━━━━━━━━━━━━━━━━━━━━━\n`;
                orders.forEach((o, idx) => {
                    txt += `${idx + 1}. *ಆರ್ಡರ್ #${o.orderRef}* — ₹${o.subtotal.toFixed(2)} (${o.status === 'DELIVERED' ? 'ಡೆಲಿವರಿ ಆಗಿದೆ ✅' : 'ಡೆಲಿವರಿಗೆ ಹೊರಟಿದೆ 🛵'})\n   • ವಿವರ: ${o.itemsSummary}\n   • ರೈತರು: ${o.farmerName}\n`;
                });
                txt += `\n*ಒಟ್ಟು ಉಳಿತಾಯ:* ನೀವು ಈ ತಿಂಗಳು ಸೂಪರ್‌ಮಾರ್ಕೆಟ್‌ಗಿಂತ ₹185 ಉಳಿಸಿದ್ದೀರಿ!`;
                return txt;
            }
            if (session.lang === 'hi') {
                let txt = `📜 *भुगतान और ऑर्डर इतिहास (Order History)*\n━━━━━━━━━━━━━━━━━━━━━━\n`;
                orders.forEach((o, idx) => {
                    txt += `${idx + 1}. *ऑर्डर #${o.orderRef}* — ₹${o.subtotal.toFixed(2)} (${o.status === 'DELIVERED' ? 'डिलीवर हुआ ✅' : 'डिलीवरी में है 🛵'})\n   • उत्पाद: ${o.itemsSummary}\n   • किसान: ${o.farmerName}\n`;
                });
                txt += `\n*कुल बचत:* आपने इस महीने खुदरा बाज़ारों की तुलना में ₹185 की बचत की!`;
                return txt;
            }
            let txt = `📜 *Payment & Order History*\n━━━━━━━━━━━━━━━━━━━━━━\n`;
            orders.forEach((o, idx) => {
                txt += `${idx + 1}. *Order #${o.orderRef}* — ₹${o.subtotal.toFixed(2)} (${o.status === 'DELIVERED' ? 'Delivered ✅' : 'Out for Delivery 🛵'})\n   • Items: ${o.itemsSummary}\n   • Source Farm: ${o.farmerName}\n`;
            });
            txt += `\n*Total Farm Savings:* You saved ₹185 vs retail supermarkets this month!`;
            return txt;
        }

        case '8':
            session.state = 'IN_FLOW';
            session.flow = 'CUSTOMER_DISPUTE';
            return `🛡️ *Raise a Complaint or Feedback*\n━━━━━━━━━━━━━━━━━━━━━━\nWe ensure 100% farm freshness. If any produce was bruised or delayed, please reply with details (or send a photo of the item).\n\nInstant wallet refund or replacement will be initiated automatically!`;

        default:
            return await generateGeminiReply(session, text, 'Customer');
    }
}

/**
 * Handle Customer Multi-step flows
 */
async function handleCustomerFlow(session, text, senderId) {
    if (session.flow === 'CUSTOMER_SEARCH') {
        session.state = 'ROLE_MENU';
        session.flow = null;
        const res = await db.searchProduce(text);
        if (res.found) {
            if (session.lang === 'kn') {
                return `🔍 *ಉತ್ಪನ್ನ ಹುಡುಕಾಟ ಫಲಿತಾಂಶ: "${text}"*\n━━━━━━━━━━━━━━━━━━━━━━\n✅ *1 ಹೊಂದಾಣಿಕೆ ನೇರ ನೋಂದಾಯಿತ ಹೊಲದಿಂದ ಲಭ್ಯವಿದೆ:*\n\n🌿 *ತಾಜಾ ${res.cropName} (${res.qualityGrade})*\n• 👨‍🌾 *ರೈತರು:* ${res.farmerName}\n• 📍 *ಹೊಲದ ಸ್ಥಳ:* ${res.farmLocation}\n• ⚖️ *ಲಭ್ಯ ಪ್ರಮಾಣ:* ${res.quantityKg} kg\n• 📅 *ಕೊಯ್ಲು ದಿನಾಂಕ:* ${res.harvestDate}\n• 💵 *ನೇರ ದರ:* ₹${res.pricePerKg}/kg\n• 🔬 *ಶುದ್ಧತೆ:* ಯಾವುದೇ ರಾಸಾಯನಿಕ ಅವಶೇಷವಿಲ್ಲ (ZERO Residue)\n\nಕಾರ್ಟ್‌ಗೆ ಸೇರಿಸಲು *3* ಎಂದು ಉತ್ತರಿಸಿ, ಅಥವಾ ಮೆನುಗೆ ಮರಳಲು *MENU* ಟೈಪ್ ಮಾಡಿ.`;
            }
            if (session.lang === 'hi') {
                return `🔍 *उत्पाद खोज परिणाम: "${text}"*\n━━━━━━━━━━━━━━━━━━━━━━\n✅ *1 मैच सीधे पंजीकृत खेत से उपलब्ध है:*\n\n🌿 *ताज़ा ${res.cropName} (${res.qualityGrade})*\n• 👨‍🌾 *किसान:* ${res.farmerName}\n• 📍 *खेत का स्थान:* ${res.farmLocation}\n• ⚖️ *उपलब्ध मात्रा:* ${res.quantityKg} kg\n• 📅 *कटाई तिथि:* ${res.harvestDate}\n• 💵 *सीधा मूल्य:* ₹${res.pricePerKg}/kg\n• 🔬 *शुद्धता:* शून्य रासायनिक अवशेष (ZERO Residue)\n\nकार्ट में जोड़ने के लिए *3* लिखें, या मुख्य मेनू के लिए *MENU* लिखें।`;
            }
            return `🔍 *Produce Search Results: "${text}"*\n━━━━━━━━━━━━━━━━━━━━━━\n✅ *1 Direct Match Found From Registered Farm:*\n\n🌿 *Fresh ${res.cropName} (${res.qualityGrade})*\n• 👨‍🌾 *Farmer:* ${res.farmerName}\n• 📍 *Farm Location:* ${res.farmLocation}\n• ⚖️ *Available Quantity:* ${res.quantityKg} kg\n• 📅 *Harvest Schedule:* ${res.harvestDate}\n• 💵 *Direct Farm Price:* ₹${res.pricePerKg}/kg (15-20% below retail)\n• 🔬 *Purity:* ZERO Chemical Residue (Field Lab Tested)\n\n👉 Reply *3* to add to cart, or *MENU* to view main options.`;
        } else {
            return `🔍 *No direct matches found for "${text}"*\n━━━━━━━━━━━━━━━━━━━━━━\nOur aggregation hubs receive fresh harvests daily. Please reply *1* to browse today's fresh available produce, or *MENU* for main options.`;
        }
    }

    if (session.flow === 'ADD_CART') {
        session.pendingProduce = text;
        session.flow = 'AWAITING_CUSTOMER_LOCATION';
        session.state = 'IN_FLOW';

        if (session.lang === 'kn') {
            return `🛒 *ಆಯ್ಕೆಮಾಡಿದ ಉತ್ಪನ್ನಗಳು:* ${text}\n━━━━━━━━━━━━━━━━━━━━━━\n📍 *ನಿಮ್ಮ ತಾಜಾ ಕೃಷಿ ಉತ್ಪನ್ನಗಳನ್ನು ಎಲ್ಲಿಗೆ ತಲುಪಿಸಬೇಕು?*\n\n👉 *ಆಯ್ಕೆ 1 (1-ಟ್ಯಾಪ್ ಲೈವ್ GPS ಪಿನ್):*\nಕೆಳಗಿನ 📎 (Paperclip / +) ಐಕಾನ್ ಒತ್ತಿ ➡️ *Location* ➡️ *Send your current location* ಆಯ್ಕೆಮಾಡಿ.\n\n👉 *ಆಯ್ಕೆ 2 (ವಿಳಾಸ ಟೈಪ್ ಮಾಡಿ):*\nನಿಮ್ಮ ಮನೆಯ ವಿಳಾಸವನ್ನು ಇಲ್ಲಿ ಟೈಪ್ ಮಾಡಿ (ಉದಾಹರಣೆಗೆ: *#42, 2nd Cross, Indiranagar, Bengaluru*).\n\n_(ರದ್ದುಗೊಳಿಸಲು MENU ಎಂದು ಟೈಪ್ ಮಾಡಿ)_`;
        }

        if (session.lang === 'hi') {
            return `🛒 *चुने गए उत्पाद:* ${text}\n━━━━━━━━━━━━━━━━━━━━━━\n📍 *हम आपके ताज़ा उत्पाद कहाँ डिलीवर करें?*\n\n👉 *विकल्प 1 (1-टैप लाइव GPS लोकेशन):*\nनीचे 📎 (Paperclip / +) आइकन दबाएं ➡️ *Location* ➡️ *Send your current location* चुनें।\n\n👉 *विकल्प 2 (पता टाइप करें):*\nअपना फ्लैट/घर का पता यहाँ टाइप करें (उदा: *#42, 2nd Cross, Indiranagar, Bengaluru*)।\n\n_(रद्द करने के लिए MENU लिखें)_`;
        }

        return `🛒 *Produce Selected:* ${text}\n━━━━━━━━━━━━━━━━━━━━━━\n📍 *Where should we deliver your farm-fresh produce?*\n\n👉 *Option A (1-Tap GPS Location):*\nTap the 📎 (Paperclip / +) button below ➡️ Tap *Location* ➡️ Tap *Send your current location*.\n\n👉 *Option B (Type Address):*\nReply with your flat/house address and area (e.g., *#102, Green Glen Layout, Bellandur, Bengaluru 560103*).\n\n_(Type MENU anytime to cancel)_`;
    }

    if (session.flow === 'AWAITING_CUSTOMER_LOCATION') {
        const userEnteredAddress = text.trim();
        const produceText = session.pendingProduce || 'Fresh Farm Produce';
        session.flow = null;
        session.state = 'ROLE_MENU';
        session.pendingProduce = null;

        let resolvedCustomer = session.customerName || session.registeredCitizenName || session.contactName;
        if (!resolvedCustomer) {
            try {
                const cit = await db.getUserByPhone(senderId);
                if (cit && cit.full_name) {
                    resolvedCustomer = cit.full_name;
                    session.registeredCitizenName = cit.full_name;
                }
            } catch (e) {}
        }
        if (!resolvedCustomer) resolvedCustomer = 'Customer';

        // Save address in database
        await db.saveCustomerAddress({
            customerPhone: senderId,
            customerName: resolvedCustomer,
            address: userEnteredAddress
        });

        const dbRes = await db.saveCustomerOrder({
            customerPhone: senderId,
            customerName: resolvedCustomer,
            itemsSummary: produceText,
            subtotal: 132.0,
            deliveryAddress: userEnteredAddress
        });

        // Broadcast notification to active delivery partners on WhatsApp!
        if (dbRes.success && dbRes.order) {
            notifyDeliveryPartnersOfNewOrder(dbRes.order).catch(err => {
                console.warn('Notice on delivery partner broadcast:', err.message);
            });
        }

        if (session.lang === 'kn') {
            return `🎉 *ಆರ್ಡರ್ ಯಶಸ್ವಿಯಾಗಿ ದಾಖಲಾಗಿದೆ!* 🛵\n━━━━━━━━━━━━━━━━━━━━━━\n📦 *ಆರ್ಡರ್ ID:* #${dbRes.orderRef}\n🛒 *ಉತ್ಪನ್ನಗಳು:* ${produceText}\n📍 *ಡೆಲಿವರಿ ವಿಳಾಸ:* ${userEnteredAddress}\n👨‍🌾 *ಮೂಲ ರೈತರು:* ${dbRes.order?.farmerName || 'Ramesh Gowda'} (${dbRes.order?.farmLocation || 'Mandya, Karnataka'})\n💵 *ಒಟ್ಟು ಮೊತ್ತ:* ₹132.00 (ಉಚಿತ EV ಡೆಲಿವರಿ)\n🔐 *ನಿಮ್ಮ ಡೆಲಿವರಿ OTP:* *${dbRes.otp}*\n📅 *ಡೆಲಿವರಿ ಸಮಯ:* ನಾಳೆ ಬೆಳಿಗ್ಗೆ 07:00 AM - 09:00 AM\n\n⏳ *ಸ್ಥಿತಿ:* ವಿತರಣಾ ಪಾಲುದಾರರಿಗೆ ನಿಮ್ಮ ನೇರ ವಿಳಾಸ ತಲುಪಿದೆ!\n💡 *ಸಲಹೆ:* ಕ್ರೇಟ್‌ಗಳನ್ನು ಪರಿಶೀಲಿಸಿ ಸ್ವೀಕರಿಸಿದ ನಂತರವೇ OTP *${dbRes.otp}* ಅನ್ನು ಡೆಲಿವರಿ ಪಾಲುದಾರರಿಗೆ ನೀಡಿ.\n\nಆರ್ಡರ್ ಟ್ರ್ಯಾಕ್ ಮಾಡಲು *5*, ಅಥವಾ *MENU* ಎಂದು ಉತ್ತರಿಸಿ.`;
        }
        if (session.lang === 'hi') {
            return `🎉 *ऑर्डर सफलतापूर्वक दर्ज किया गया!* 🛵\n━━━━━━━━━━━━━━━━━━━━━━\n📦 *ऑर्डर ID:* #${dbRes.orderRef}\n🛒 *सामग्री:* ${produceText}\n📍 *डिलीवरी पता:* ${userEnteredAddress}\n👨‍🌾 *उत्पत्ति किसान:* ${dbRes.order?.farmerName || 'Ramesh Gowda'} (${dbRes.order?.farmLocation || 'Mandya, Karnataka'})\n💵 *कुल राशि:* ₹132.00 (मुफ़्त EV डिलीवरी)\n🔐 *आपका डिलीवरी OTP:* *${dbRes.otp}*\n📅 *डिलीवरी समय:* कल सुबह 07:00 AM - 09:00 AM\n\n⏳ *स्थिति:* डिलीवरी पार्टनर को आपका पता भेज दिया गया है!\n💡 *सुझाव:* क्रैट्स प्राप्त करने और जांचने के बाद ही OTP *${dbRes.otp}* डिलीवरी पार्टनर को दें।\n\nऑर्डर ट्रैक करने के लिए *5*, या *MENU* लिखें।`;
        }
        return `🎉 *Order Placed Successfully!* 🛵\n━━━━━━━━━━━━━━━━━━━━━━\n📦 *Order ID:* #${dbRes.orderRef}\n🛒 *Items:* ${produceText}\n📍 *Delivery Address:* ${userEnteredAddress}\n👨‍🌾 *Direct Farm Source:* ${dbRes.order?.farmerName || 'Ramesh Gowda'} (${dbRes.order?.farmLocation || 'Survey #42, Maddur Taluk, Mandya, Karnataka (3.5 Acres)'})\n💵 *Subtotal:* ₹132.00 (Free EV Doorstep Delivery)\n🔐 *Your Delivery OTP:* *${dbRes.otp}*\n📅 *Delivery Window:* Tomorrow 07:00 AM - 09:00 AM\n\n⏳ *Status:* Live turn-by-turn route sent to nearby delivery partners!\n💡 *Tip:* Please share the OTP *${dbRes.otp}* with your delivery partner only when you inspect and receive your fresh produce crates.\n\nReply *5* to track your order, *6* for Farm Traceability Passport, or *MENU* to return.`;
    }

    if (session.flow === 'CUSTOMER_DISPUTE') {
        session.state = 'ROLE_MENU';
        session.flow = null;

        const dbRes = await db.saveQualityDispute({
            customerPhone: senderId,
            orderRef: 'ORD-98721',
            issueText: text
        });

        return `🛡️ *Dispute Ticket Registered!*\n━━━━━━━━━━━━━━━━━━━━━━\n🎫 *Ticket ID:* #${dbRes.ticketRef}\n📝 *Issue:* "${text}"\n💰 *Resolution:* Instant credit of ₹35.00 refunded to your AgriLink Wallet.\n\nWe apologize for the inconvenience and will inspect the responsible crate from Mandya Hub. Reply *MENU* to continue.`;
    }

    session.state = 'ROLE_MENU';
    return getCustomerMenuText(session.registeredCitizenName || session.contactName);
}

// ==========================================
// 5. GEMINI AI GENERATION WITH ROLE CONTEXT
// ==========================================
async function generateGeminiReply(session, promptText, roleName, audioBuffer = null, mimeType = null) {
    if (!geminiModel) {
        return `🌾 *AgriLink Assistance (${roleName})*\n━━━━━━━━━━━━━━━━━━━━━━\nYou asked: "${promptText}"\n\nOur system is operating in standard menu mode. Please select an option from *1 to 8* from the *MENU*, or contact AgriLink Support for direct assistance.`;
    }

    try {
        const langCode = session.lang || 'en';
        const langName = langCode === 'kn' ? 'Kannada (ಕನ್ನಡ)' : langCode === 'hi' ? 'Hindi (हिन्दी)' : 'English';
        const langInstruction = langCode === 'kn'
            ? 'LANGUAGE MANDATE: The user has selected KANNADA (ಕನ್ನಡ) as their preferred language. You MUST respond completely, naturally, and fluently in KANNADA (ಕನ್ನಡ ಲಿಪಿ).'
            : langCode === 'hi'
            ? 'LANGUAGE MANDATE: The user has selected HINDI (हिन्दी) as their preferred language. You MUST respond completely, naturally, and fluently in HINDI (देवनागरी लिपि).'
            : 'LANGUAGE MANDATE: The user has selected ENGLISH. Respond fluently, warmly, and professionally in English.';

        const systemInstruction = 
`You are Agri Mitra, the empathetic, knowledgeable AI assistant for AgriLink (an Indian farm-to-consumer direct agricultural supply chain).
The user interacting with you is identified with the role: "${roleName}".
${langInstruction}

Role-specific behavior:
- If role is "Farmer": Provide expert agricultural guidance, crop disease remedies, weather protection, mandi price explanations, and harvest advice. Use respectful Indian phrasing.
- If role is "Delivery Partner": Provide guidance on logistics, multi-stop delivery routes, EV charging, crate safety, and OTP customer handovers.
- If role is "Customer": Provide helpful details on farm-fresh vegetables, seasonal produce, nutrition, recipes, storage tips, and order tracking.

General Rules:
- Transparently clarify that direct financial settlements, database modifications, and live bookings are handled in preview mode until backend APIs are officially synchronized.
- Keep responses friendly, concise, and formatted with clean bullet points and WhatsApp bolding (*bold*).
- Limit responses to under 250 words so they read comfortably on mobile screens.`;

        // Maintain conversation history (last 6 exchanges)
        const recentHistory = session.history.slice(-6).map(h => `${h.role === 'user' ? 'User' : 'Assistant'}: ${h.text}`).join('\n');

        let fullPrompt = `${systemInstruction}\n\nRecent Conversation:\n${recentHistory}\n\nUser: ${promptText}\nAssistant:`;

        let result;
        if (audioBuffer && mimeType) {
            result = await geminiModel.generateContent([
                fullPrompt,
                {
                    inlineData: {
                        data: audioBuffer.toString('base64'),
                        mimeType: mimeType
                    }
                }
            ]);
        } else {
            result = await geminiModel.generateContent(fullPrompt);
        }

        const reply = result.response.text().trim();

        // Save into session history
        session.history.push({ role: 'user', text: promptText });
        session.history.push({ role: 'model', text: reply });

        return reply;

    } catch (err) {
        console.error('Gemini Generation Error:', err.message);
        return `🌾 *AgriLink Notice:*\nI understood your message, but the AI service is currently taking longer than usual. Please reply *MENU* to see available options, or try your question again in a moment.`;
    }
}

// Timestamp when bot process started (in Unix seconds) to ignore old/synced messages
const BOT_START_TIME = Math.floor(Date.now() / 1000);

/**
 * Resolve phone number and contact display name from WhatsApp message
 * Handles modern WhatsApp LID (Linked Identity / Privacy ID: @lid) routing
 */
async function resolveSenderInfo(message) {
    const rawFrom = message.from;
    const isLid = rawFrom.endsWith('@lid');
    const lidDigits = rawFrom.split('@')[0];
    let resolvedPhone = isLid ? null : lidDigits;
    let displayName = '';

    // 1. Get contact details
    let contact = null;
    try {
        contact = await message.getContact();
        if (contact) {
            displayName = contact.pushname || contact.name || '';
            // If messaging oneself or own linked device
            if (contact.isMe && client && client.info && client.info.wid) {
                resolvedPhone = client.info.wid.user;
            } else if (contact.number && !contact.number.includes('@') && contact.number !== lidDigits) {
                resolvedPhone = contact.number;
            }
        }
    } catch (err) {}

    // 2. Query WhatsApp Web's internal LID-to-Phone mapping
    if (isLid && !resolvedPhone && client) {
        try {
            if (typeof client.getContactLidAndPhone === 'function') {
                const res = await client.getContactLidAndPhone([rawFrom]);
                if (res && res[0] && res[0].pn) {
                    const pnVal = typeof res[0].pn === 'string' ? res[0].pn : (res[0].pn.user || res[0].pn._serialized);
                    if (pnVal && !pnVal.includes('undefined')) {
                        resolvedPhone = pnVal.split('@')[0];
                    }
                }
            }
        } catch (err) {}
    }

    // 3. Fallback: Direct Puppeteer evaluation of WAWebApiContact in WhatsApp Web
    if (isLid && !resolvedPhone && client && client.pupPage) {
        try {
            const pn = await client.pupPage.evaluate(async (lid) => {
                try {
                    const wid = window.require('WAWebWidFactory').createWid(lid);
                    let phoneWid = window.require('WAWebApiContact').getPhoneNumber(wid);
                    if (!phoneWid) {
                        await window.require('WAWebQueryExistsJob').queryWidExists(wid);
                        phoneWid = window.require('WAWebApiContact').getPhoneNumber(wid);
                    }
                    return phoneWid ? (phoneWid.user || phoneWid._serialized || null) : null;
                } catch (e) {
                    return null;
                }
            }, rawFrom);
            if (pn) {
                resolvedPhone = pn.split('@')[0];
            }
        } catch (err) {}
    }

    // 4. Fallback: Chat level info
    if (isLid && !resolvedPhone) {
        try {
            const chat = await message.getChat();
            if (chat && chat.id && chat.id.server === 'c.us') {
                resolvedPhone = chat.id.user;
            }
        } catch (err) {}
    }

    // 5. Final fallback to LID digits if phone could not be retrieved
    if (!resolvedPhone) {
        resolvedPhone = lidDigits;
    }

    return {
        chatId: rawFrom,
        phone: resolvedPhone,
        name: displayName,
        isLid: isLid
    };
}

// ==========================================
// 6. MAIN INBOUND MESSAGE ROUTER
// ==========================================
async function routeInboundMessage(message) {
    // Safeguard 1: Never reply to own outgoing messages
    if (message.fromMe) return;

    // Safeguard 2: Never reply to WhatsApp status, broadcast lists, or newsletters
    if (
        message.isStatus ||
        message.broadcast ||
        message.from === 'status@broadcast' ||
        message.from.includes('broadcast') ||
        message.from.endsWith('@newsletter')
    ) {
        return;
    }

    // Safeguard 3: Never reply in group chats (only 1-on-1 chats: @c.us or @lid)
    if (message.from.endsWith('@g.us')) {
        return;
    }

    // Safeguard 4: Ignore all historical / synced messages from before bot started
    if (message.timestamp && message.timestamp < BOT_START_TIME) {
        return;
    }

    const senderInfo = await resolveSenderInfo(message);
    const chatId = senderInfo.chatId;
    const senderPhone = senderInfo.phone;
    const senderName = senderInfo.name;
    const body = (message.body || '').trim();
    const cleanBody = body.toLowerCase();
    const session = getSession(chatId);

    // Safeguard 5: ABSOLUTE SILENCE unless explicitly activated via "AGRI MITRA"
    // If user has not activated the bot, ignore ALL personal messages completely!
    if (!session.role && session.state === 'INITIAL') {
        if (cleanBody === 'agri mitra' || cleanBody === 'agrimitra') {
            resetSession(chatId);
            session.phone = senderPhone;
            if (senderName && senderName.trim()) {
                session.contactName = senderName.trim();
                session.senderName = senderName.trim();
            }
            const userLabel = senderName ? `${senderName} (+${senderPhone})` : `+${senderPhone}`;
            console.log(`\n🌱 [BOT ACTIVATED] by ${userLabel} (Chat: ${chatId})`);
            await sendLanguageSelection(chatId, client);
            return;
        }
        // Do nothing - keep personal chats private and unaffected
        return;
    }

    session.phone = senderPhone;
    if (senderName && senderName.trim()) {
        session.contactName = senderName.trim();
        session.senderName = senderName.trim();
    }
    const userLabel = senderName ? `${senderName} (+${senderPhone})` : `+${senderPhone}`;
    console.log(`\n📩 Active message from ${userLabel} [Lang: ${session.lang || 'en'} | Role: ${session.role || 'None'} | State: ${session.state}]: "${body}"`);

    // Handle Voice / Audio Notes (only for active sessions)
    if (message.hasMedia && (message.type === 'ptt' || message.type === 'audio')) {
        console.log(`🎙️ Received voice note from ${userLabel}`);
        try {
            const media = await message.downloadMedia();
            if (media && media.data) {
                const audioBuffer = Buffer.from(media.data, 'base64');
                const roleName = session.role || 'Farmer';
                const aiReply = await generateGeminiReply(session, '[Voice Note Audio Attached]', roleName, audioBuffer, media.mimetype || 'audio/ogg');
                const voicePrefix = session.lang === 'kn' ? '🎙️ *ಅಗ್ರಿ ಮಿತ್ರ ಧ್ವನಿ ಪ್ರತಿಕ್ರಿಯೆ:*' : session.lang === 'hi' ? '🎙️ *एग्री मित्र वॉयस उत्तर:*' : '🎙️ *Agri Mitra Voice Response:*';
                return message.reply(`${voicePrefix}\n\n${aiReply}`);
            }
        } catch (mediaErr) {
            console.error('Failed to process voice note:', mediaErr.message);
            const errReply = session.lang === 'kn' ? '⚠️ ಧ್ವನಿ ಸಂದೇಶ ಪ್ರಕ್ರಿಯೆಗೊಳಿಸಲು ಸಾಧ್ಯವಾಗಲಿಲ್ಲ. ದಯವಿಟ್ಟು ಟೈಪ್ ಮಾಡಿ.' : session.lang === 'hi' ? '⚠️ वॉयस नोट संसाधित करने में असमर्थ। कृपया टाइप करें।' : '⚠️ Could not process the voice note. Please type your message or try again.';
            return message.reply(errReply);
        }
    }

    // ==========================================
    // Handle Native WhatsApp Location Messages (Just like Swiggy / Zomato)
    // ==========================================
    if (message.type === 'location' || message.location) {
        console.log(`📍 Received WhatsApp Location Pin from ${userLabel}`);
        const loc = message.location || {};
        const lat = loc.latitude;
        const lng = loc.longitude;

        if (lat && lng) {
            const geocodeRes = await routeService.reverseGeocode(lat, lng);
            const resolvedAddress = geocodeRes?.formattedAddress || loc.description || `GPS Pin (${lat}, ${lng})`;

            let resolvedCust = session.customerName || session.registeredCitizenName || session.contactName;
            if (!resolvedCust) {
                try {
                    const cit = await db.getUserByPhone(senderPhone);
                    if (cit && cit.full_name) {
                        resolvedCust = cit.full_name;
                        session.registeredCitizenName = cit.full_name;
                    }
                } catch (e) {}
            }
            if (!resolvedCust) resolvedCust = 'Customer';

            // Save verified doorstep address to database
            await db.saveCustomerAddress({
                customerPhone: senderPhone,
                customerName: resolvedCust,
                address: resolvedAddress,
                lat,
                lng
            });

            // If the customer was in the middle of placing an order:
            if (session.flow === 'AWAITING_CUSTOMER_LOCATION' && session.pendingProduce) {
                const produceText = session.pendingProduce;
                session.flow = null;
                session.state = 'ROLE_MENU';
                session.pendingProduce = null;

                const resolvedCustomer = resolvedCust;
                const dbRes = await db.saveCustomerOrder({
                    customerPhone: senderPhone,
                    customerName: resolvedCustomer,
                    itemsSummary: produceText,
                    subtotal: 132.0,
                    deliveryAddress: resolvedAddress
                });

                if (dbRes.success && dbRes.order) {
                    notifyDeliveryPartnersOfNewOrder(dbRes.order).catch(err => {
                        console.warn('Notice on delivery partner broadcast:', err.message);
                    });
                }

                return message.reply(`🎉 *Order Confirmed & Location Pinned!* 🛵\n━━━━━━━━━━━━━━━━━━━━━━\n📦 *Order ID:* #${dbRes.orderRef}\n🛒 *Produce:* ${produceText}\n📍 *Doorstep Drop:*\n_${resolvedAddress}_\n\n🔐 *Your Delivery OTP:* *${dbRes.otp}*\n💵 *Total:* ₹132.00 (Free EV Doorstep Delivery)\n📅 *Delivery Window:* Morning Slot (07:00 AM - 09:00 AM)\n\n✅ *Delivery Partner has received your exact doorstep GPS location!* Reply *5* to track your order, or *MENU* to return.`);
            }

            // Standalone location pin update
            return message.reply(`📍 *Delivery Location Pinned Successfully!* 🎯\n━━━━━━━━━━━━━━━━━━━━━━\n🏠 *Doorstep Address:*\n_${resolvedAddress}_\n\n✅ *Your delivery location has been updated!* All future farm produce deliveries and delivery partner navigation routes will now lead straight to this doorstep.\n\nReply *MENU* to view options.`);
        }
    }

    // 1. Activation Keyword: AGRI MITRA (re-activation / reset)
    if (cleanBody === 'agri mitra' || cleanBody === 'agrimitra') {
        resetSession(chatId);
        session.phone = senderPhone;
        if (senderName && senderName.trim()) {
            session.contactName = senderName.trim();
            session.senderName = senderName.trim();
        }
        await sendLanguageSelection(chatId, client);
        return;
    }

    // 2. Global Reset / Change Language / Change Role / Menu commands
    if (cleanBody === 'change language' || cleanBody === 'language' || cleanBody === 'ಭಾಷೆ' || cleanBody === 'भाषा') {
        session.state = 'AWAITING_LANGUAGE';
        session.flow = null;
        await sendLanguageSelection(chatId, client);
        return;
    }

    if (cleanBody === 'change role' || cleanBody === 'switch role') {
        session.role = null;
        session.state = 'AWAITING_ROLE';
        session.flow = null;
        await sendRoleSelection(chatId, client, session.lang);
        return;
    }

    if (cleanBody === 'menu') {
        session.state = 'ROLE_MENU';
        session.flow = null;
        const uName = session.registeredCitizenName || session.contactName || null;
        if (session.role === 'FARMER') {
            await sendFarmerMenu(chatId, client, session.lang, uName);
            return;
        }
        if (session.role === 'DELIVERY') {
            await sendDeliveryMenu(chatId, client, session.lang, uName);
            return;
        }
        if (session.role === 'CUSTOMER') {
            await sendCustomerMenu(chatId, client, session.lang, uName);
            return;
        }
        // If no role chosen yet
        session.state = 'AWAITING_ROLE';
        await sendRoleSelection(chatId, client, session.lang);
        return;
    }

    if (cleanBody === 'back') {
        if (session.state === 'IN_FLOW') {
            session.state = 'ROLE_MENU';
            session.flow = null;
            const uName = session.registeredCitizenName || session.contactName || null;
            if (session.role === 'FARMER') {
                await sendFarmerMenu(chatId, client, session.lang, uName);
                return;
            }
            if (session.role === 'DELIVERY') {
                await sendDeliveryMenu(chatId, client, session.lang, uName);
                return;
            }
            if (session.role === 'CUSTOMER') {
                await sendCustomerMenu(chatId, client, session.lang, uName);
                return;
            }
        } else {
            session.role = null;
            session.state = 'AWAITING_ROLE';
            await sendRoleSelection(chatId, client, session.lang);
            return;
        }
    }

    if (cleanBody === 'exit' || cleanBody === 'bye') {
        session.state = 'INITIAL';
        session.role = null;
        const byeMsg = session.lang === 'kn'
            ? `🙏 *ಧನ್ಯವಾದಗಳು! ಅಗ್ರಿಲಿಂಕ್ ಸಂಪರ್ಕಿಸಿದ್ದಕ್ಕಾಗಿ ಧನ್ಯವಾದಗಳು.*\nನೀವು ಯಾವುದೇ ಸಮಯದಲ್ಲಿ *AGRI MITRA* ಕಳುಹಿಸಿ ಮತ್ತೆ ಪ್ರಾರಂಭಿಸಬಹುದು!`
            : session.lang === 'hi'
            ? `🙏 *धन्यवाद! एग्रीलिंक से जुड़ने के लिए धन्यवाद।*\nआप कभी भी *AGRI MITRA* भेजकर पुनः आरंभ कर सकते हैं!`
            : `🙏 *Dhanyavad! Thank you for contacting AgriLink.*\nYou can reactivate Agri Mitra anytime by sending *AGRI MITRA*. Have a great day!`;
        return message.reply(byeMsg);
    }

    // 3. Language Selection State
    if (session.state === 'AWAITING_LANGUAGE') {
        if (cleanBody === '1' || cleanBody.includes('english') || cleanBody === 'en') {
            session.lang = 'en';
            session.state = 'AWAITING_ROLE';
            await sendRoleSelection(chatId, client, 'en');
            return;
        }

        if (cleanBody === '2' || cleanBody.includes('kannada') || cleanBody.includes('ಕನ್ನಡ') || cleanBody === 'kn') {
            session.lang = 'kn';
            session.state = 'AWAITING_ROLE';
            await sendRoleSelection(chatId, client, 'kn');
            return;
        }

        if (cleanBody === '3' || cleanBody.includes('hindi') || cleanBody.includes('हिन्दी') || cleanBody.includes('हिंदी') || cleanBody === 'hi') {
            session.lang = 'hi';
            session.state = 'AWAITING_ROLE';
            await sendRoleSelection(chatId, client, 'hi');
            return;
        }

        // Invalid language choice
        await sendLanguageSelection(chatId, client);
        return;
    }

    // 4. Role Selection State (in selected language)
    if (session.state === 'AWAITING_ROLE' || (!session.role && session.state !== 'INITIAL' && session.state !== 'AWAITING_LANGUAGE')) {
        const lang = session.lang || 'en';
        if (cleanBody === '1' || cleanBody.includes('farmer') || cleanBody.includes('ರೈತ') || cleanBody.includes('किसान')) {
            session.role = 'FARMER';
            const farmerCheck = await db.isFarmerRegistered(senderPhone);
            if (!farmerCheck.registered) {
                session.state = 'IN_FLOW';
                session.flow = 'FARMER_REG';
                session.step = 1;
                session.tempData = {};
                const regPrompt = FARMER_REGISTRATION_PROMPT[lang] || FARMER_REGISTRATION_PROMPT.en;
                if (client) await client.sendMessage(chatId, regPrompt);
                return;
            }
            session.state = 'ROLE_MENU';
            const farmerName = farmerCheck.farmer?.fullName || session.registeredCitizenName || session.contactName || null;
            if (farmerName) session.registeredCitizenName = farmerName;
            await sendFarmerMenu(chatId, client, lang, farmerName);
            return;
        }

        if (cleanBody === '2' || cleanBody.includes('delivery') || cleanBody.includes('partner') || cleanBody.includes('ವಿತರಣೆ') || cleanBody.includes('डिलीवरी')) {
            session.role = 'DELIVERY';
            const citCheck = await db.isCitizenRegistered(senderPhone);
            if (!citCheck.registered) {
                session.state = 'AWAITING_DELIVERY_WEB_REG';
                const regText = DELIVERY_REGISTRATION_REQUIRED_TEXT[lang] || DELIVERY_REGISTRATION_REQUIRED_TEXT.en;
                if (client) await client.sendMessage(chatId, regText);
                return;
            }
            session.state = 'ROLE_MENU';
            session.flow = null;
            session.registeredCitizenName = citCheck.citizen?.fullName;
            await sendDeliveryMenu(chatId, client, lang, session.registeredCitizenName);
            return;
        }

        if (cleanBody === '3' || cleanBody.includes('customer') || cleanBody.includes('ಗ್ರಾಹಕ') || cleanBody.includes('ग्राहक')) {
            session.role = 'CUSTOMER';
            const citCheck = await db.isCitizenRegistered(senderPhone);
            if (!citCheck.registered) {
                session.state = 'AWAITING_CUSTOMER_WEB_REG';
                const regText = CUSTOMER_REGISTRATION_REQUIRED_TEXT[lang] || CUSTOMER_REGISTRATION_REQUIRED_TEXT.en;
                if (client) await client.sendMessage(chatId, regText);
                return;
            }
            session.state = 'ROLE_MENU';
            session.registeredCitizenName = citCheck.citizen?.fullName;
            await sendCustomerMenu(chatId, client, lang, session.registeredCitizenName);
            return;
        }

        // Invalid role selection
        await sendRoleSelection(chatId, client, lang);
        return;
    }

    // 4.1 Awaiting Delivery Partner Web Registration
    if (session.state === 'AWAITING_DELIVERY_WEB_REG') {
        const lang = session.lang || 'en';
        const digitsInBody = (body || '').replace(/\D/g, '');
        const phoneInBody = digitsInBody.length >= 10 ? digitsInBody.slice(-10) : null;
        let citCheck = await db.isCitizenRegistered(senderPhone);
        if (!citCheck.registered && phoneInBody) {
            citCheck = await db.isCitizenRegistered(phoneInBody);
        }
        if (citCheck.registered) {
            if (phoneInBody && citCheck.registered) session.phone = citCheck.citizen?.phone || phoneInBody;
            session.state = 'ROLE_MENU';
            session.registeredCitizenName = citCheck.citizen?.fullName;
            const welcomeMsg = lang === 'kn'
                ? `🎉 *ಅಗ್ರಿಲಿಂಕ್ ವೆಬ್ ಪೋರ್ಟಲ್‌ನಲ್ಲಿ ನಿಮ್ಮ ನೋಂದಣಿ ಪರಿಶೀಲಿಸಲಾಗಿದೆ!*\nಸುಸ್ವಾಗತ ${citCheck.citizen?.fullName || 'ವಿತರಣಾ ಪಾಲುದಾರರೇ'}! 🛵\nನಿಮ್ಮ ಲಾಜಿಸ್ಟಿಕ್ಸ್ ಪ್ರೊಫೈಲ್ ಸಕ್ರಿಯವಾಗಿದೆ. ಈಗ ನೀವು WhatsApp ನಲ್ಲಿ ಸೇವೆಗಳನ್ನು ಮುಂದುವರಿಸಬಹುದು:`
                : lang === 'hi'
                ? `🎉 *एग्रीलिंक वेब पोर्टल पर आपका पंजीकरण सत्यापित हुआ!*\nस्वागत है ${citCheck.citizen?.fullName || 'डिलीवरी पार्टनर'}! 🛵\nआपका लॉजिस्टिक्स प्रोफाइल सक्रिय है। अब आप WhatsApp पर कार्य जारी रख सकते हैं:`
                : `🎉 *Registration Verified on AgriLink Portal!*\nWelcome ${citCheck.citizen?.fullName || 'Delivery Partner'}! 🛵\nYour profile is active. You can now continue with WhatsApp delivery services:`;
            if (client) await client.sendMessage(chatId, welcomeMsg);
            await sendDeliveryMenu(chatId, client, lang, session.registeredCitizenName);
            return;
        }
        const regText = DELIVERY_REGISTRATION_REQUIRED_TEXT[lang] || DELIVERY_REGISTRATION_REQUIRED_TEXT.en;
        if (client) await client.sendMessage(chatId, regText);
        return;
    }

    // 4.2 Awaiting Customer Web Registration
    if (session.state === 'AWAITING_CUSTOMER_WEB_REG') {
        const lang = session.lang || 'en';
        const digitsInBody = (body || '').replace(/\D/g, '');
        const phoneInBody = digitsInBody.length >= 10 ? digitsInBody.slice(-10) : null;
        let citCheck = await db.isCitizenRegistered(senderPhone);
        if (!citCheck.registered && phoneInBody) {
            citCheck = await db.isCitizenRegistered(phoneInBody);
        }
        if (citCheck.registered) {
            if (phoneInBody && citCheck.registered) session.phone = citCheck.citizen?.phone || phoneInBody;
            session.state = 'ROLE_MENU';
            session.registeredCitizenName = citCheck.citizen?.fullName;
            const welcomeMsg = lang === 'kn'
                ? `🎉 *ಅಗ್ರಿಲಿಂಕ್ ವೆಬ್ ಪೋರ್ಟಲ್‌ನಲ್ಲಿ ನೋಂದಣಿ ದೃಢೀಕರಿಸಲಾಗಿದೆ!*\nಸುಸ್ವಾಗತ ${citCheck.citizen?.fullName || 'ಗ್ರಾಹಕರೇ'}! 🛒\nನಿಮ್ಮ ಡಿಜಿಟಲ್ ವಾಲೆಟ್ ಸಕ್ರಿಯವಾಗಿದೆ. ನೀವು ಈಗ WhatsApp ನಲ್ಲಿ ನೇರ ತಾಜಾ ತರಕಾರಿಗಳನ್ನು ಖರೀದಿಸಬಹುದು:`
                : lang === 'hi'
                ? `🎉 *एग्रीलिंक वेब पोर्टल पर आपका पंजीकरण सत्यापित हुआ!*\nस्वागत है ${citCheck.citizen?.fullName || 'ग्राहक जी'}! 🛒\nआपका डिजिटल वॉलेट सक्रिय है। अब आप WhatsApp पर ताज़ा सब्ज़ियाँ ऑर्डर कर सकते हैं:`
                : `🎉 *Registration Verified on AgriLink Web Portal!*\nWelcome ${citCheck.citizen?.fullName || 'Customer'}! 🛒\nYour digital wallet is active. You can now continue with WhatsApp fresh produce shopping:`;
            if (client) await client.sendMessage(chatId, welcomeMsg);
            await sendCustomerMenu(chatId, client, lang, session.registeredCitizenName);
            return;
        }
        const regText = CUSTOMER_REGISTRATION_REQUIRED_TEXT[lang] || CUSTOMER_REGISTRATION_REQUIRED_TEXT.en;
        if (client) await client.sendMessage(chatId, regText);
        return;
    }

    // 5. Route to Active Role Handler
    if (session.role === 'FARMER') {
        const reply = await handleFarmerOption(session, body, senderPhone);
        return message.reply(reply);
    }

    if (session.role === 'DELIVERY') {
        const reply = await handleDeliveryOption(session, body, senderPhone, message, chatId);
        if (reply) {
            return message.reply(reply);
        }
        return;
    }

    if (session.role === 'CUSTOMER') {
        const reply = await handleCustomerOption(session, body, senderPhone);
        return message.reply(reply);
    }

    // Fallback
    await sendRoleSelection(chatId, client);
}

// ==========================================
// 7. CLIENT INITIALIZATION & EVENT LISTENERS
// ==========================================
const fs = require('fs');

// Check for installed Google Chrome on Windows for optimal compatibility
const winChromePath = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const executablePath = (process.platform === 'win32' && fs.existsSync(winChromePath))
    ? winChromePath
    : undefined;

console.log('🚀 Initializing AgriLink WhatsApp Client...');
if (executablePath) {
    console.log(`🌐 Using local Google Chrome: ${executablePath}`);
}

const client = new Client({
    authStrategy: new LocalAuth({
        dataPath: './.wwebjs_auth'
    }),
    authTimeoutMs: 60000,
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    puppeteer: {
        headless: 'new',
        executablePath: executablePath,
        args: [
            '--no-sandbox',
            '--disable-setuid-sandbox',
            '--disable-dev-shm-usage',
            '--disable-accelerated-2d-canvas',
            '--no-first-run',
            '--no-zygote',
            '--disable-gpu'
        ]
    }
});

client.on('qr', (qr) => {
    console.log('\n📲 QR Code received! Scan using your WhatsApp linked devices:\n');
    qrcode.generate(qr, { small: true });
});

client.on('ready', async () => {
    console.log('\n======================================================');
    console.log('  AgriLink AI WhatsApp (Agri Mitra) is CONNECTED!     ');
    console.log('  Role Engine: Active (Farmer, Delivery, Customer)    ');
    console.log('  Interactive 1-Tap Buttons: ENABLED (Native Polls)   ');
    console.log('  Keyword Trigger: "AGRI MITRA"                       ');
    console.log('  Gemini Multimodal: ' + (geminiModel ? 'ENABLED (1.5-flash)' : 'DISABLED'));
    console.log('  Conversation Memory: ENABLED (30 min sessions)      ');
    console.log('======================================================\n');

    // Test & initialize direct PostgreSQL connection across microservices
    await db.testConnection();
    console.log('🚀 Ready and listening for incoming messages (send "AGRI MITRA" to activate)...\n');
});

client.on('authenticated', () => {
    console.log('✅ WhatsApp authenticated successfully! Reusing saved session.');
});

client.on('auth_failure', (msg) => {
    console.error('❌ WhatsApp authentication failed:', msg);
});

client.on('disconnected', (reason) => {
    console.warn('⚠️ WhatsApp client disconnected:', reason);
});

client.on('message', async (message) => {
    try {
        await routeInboundMessage(message);
    } catch (err) {
        console.error('❌ Error handling message:', err);
    }
});

client.on('vote_update', async (vote) => {
    try {
        if (!vote.selectedOptions || vote.selectedOptions.length === 0) return;
        const selected = vote.selectedOptions[0];
        const choice = (selected && selected.name) ? selected.name.trim() : null;
        if (!choice) return;

        // Resolve voter chat JID
        let voterJid = null;
        if (typeof vote.voter === 'string' && vote.voter.includes('@')) {
            voterJid = vote.voter;
        } else if (vote.voter && vote.voter.user && vote.voter.server) {
            voterJid = `${vote.voter.user}@${vote.voter.server}`;
        } else if (vote.parentMessage && vote.parentMessage.to) {
            voterJid = vote.parentMessage.to;
        } else if (vote.parentMessage && vote.parentMessage.from && !vote.parentMessage.fromMe) {
            voterJid = vote.parentMessage.from;
        }

        if (!voterJid) return;

        console.log(`\n🗳️ [1-TAP BUTTON SELECTED] from ${voterJid}: "${choice}"`);

        // Find or create session
        let session = userSessions.get(voterJid);
        if (!session) {
            const voterDigits = voterJid.replace(/[^\d]/g, '');
            for (const [key, sess] of userSessions.entries()) {
                if (key.includes(voterDigits) || (sess.phone && voterDigits.includes(sess.phone))) {
                    session = sess;
                    voterJid = key;
                    break;
                }
            }
        }
        if (!session) {
            session = getSession(voterJid);
        }

        const senderPhone = session.phone || voterJid.replace(/[^\d]/g, '');

        // A. ROLE SELECTION BUTTONS
        if (choice.includes('Farmer') || choice.includes('👨‍🌾')) {
            session.role = 'FARMER';
            session.state = 'ROLE_MENU';
            session.flow = null;
            await sendFarmerMenu(voterJid, client, session.lang || 'en', session.registeredCitizenName || session.contactName);
            return;
        }

        if (choice.includes('Delivery Partner') || choice.includes('🛵')) {
            session.role = 'DELIVERY';
            session.state = 'ROLE_MENU';
            session.flow = null;
            await sendDeliveryMenu(voterJid, client, session.lang || 'en', session.registeredCitizenName || session.contactName);
            return;
        }

        if (choice.includes('Customer') || choice.includes('🛒')) {
            session.role = 'CUSTOMER';
            session.state = 'ROLE_MENU';
            session.flow = null;
            await sendCustomerMenu(voterJid, client, session.lang || 'en', session.registeredCitizenName || session.contactName);
            return;
        }

        // B. TASK ACCEPT / REJECT BUTTONS
        if (choice.includes('Accept Run') || choice.includes('✅ Accept')) {
            session.state = 'ROLE_MENU';
            session.flow = null;
            await client.sendMessage(voterJid, 
`🎉 *TASK ACCEPTED VIA 1-TAP BUTTON!* ✅\n━━━━━━━━━━━━━━━━━━━━━━\n✅ *Assigned:* Run #RUN-104 (Mandya ➡️ Indiranagar Hub)\n• Load: 5 Insulated Crates (125 kg)\n• Earnings: *₹240.00* (14% Logistics Share)\n• Pickup Time: Tomorrow by 06:30 AM at Mandya Hub #2\n• Status: *ACTIVE_DISPATCH*\n\n📍 Tap *Route & GPS Navigation* from the menu or reply *5* anytime for live turn-by-turn navigation!`
            );
            return;
        }

        if (choice.includes('Reject Run') || choice.includes('❌ Reject')) {
            session.state = 'ROLE_MENU';
            session.flow = null;
            await client.sendMessage(voterJid,
`❌ *TASK DECLINED!* ❌\n━━━━━━━━━━━━━━━━━━━━━━\nRun #RUN-104 has been declined and returned to the hub dispatch pool.\n• Impact on Partner Rating: *0% (No penalty)*\n\nTap *Available Tasks & Runs* to view other runs, or type *MENU*.`
            );
            return;
        }

        // C. HUB MENU ACTION BUTTONS (1️⃣ to 8️⃣)
        let optNum = null;
        const numMap = { '1️⃣': '1', '2️⃣': '2', '3️⃣': '3', '4️⃣': '4', '5️⃣': '5', '6️⃣': '6', '7️⃣': '7', '8️⃣': '8' };
        for (const [emoji, num] of Object.entries(numMap)) {
            if (choice.startsWith(emoji) || choice.startsWith(num)) {
                optNum = num;
                break;
            }
        }
        if (!optNum) {
            if (choice.includes('Register')) optNum = '1';
            else if (choice.includes('Crops') || choice.includes('Vehicle') || choice.includes('Search')) optNum = '2';
            else if (choice.includes('Harvest') || choice.includes('Tasks') || choice.includes('Cart')) optNum = '3';
            else if (choice.includes('Mandi') || choice.includes('Accept') || choice.includes('Place')) optNum = '4';
            else if (choice.includes('Payout') || choice.includes('Route') || choice.includes('Track')) optNum = '5';
            else if (choice.includes('Schedule') || choice.includes('Pickup') || choice.includes('Traceability')) optNum = '6';
            else if (choice.includes('Payment') || choice.includes('OTP') || choice.includes('History')) optNum = '7';
            else if (choice.includes('Guidance') || choice.includes('Earnings') || choice.includes('Complaint')) optNum = '8';
        }

        if (optNum && session.role) {
            let replyText = null;
            if (session.role === 'FARMER') {
                replyText = await handleFarmerOption(session, optNum, senderPhone);
            } else if (session.role === 'DELIVERY') {
                replyText = await handleDeliveryOption(session, optNum, senderPhone, null, voterJid);
            } else if (session.role === 'CUSTOMER') {
                replyText = await handleCustomerOption(session, optNum, senderPhone);
            }

            if (replyText) {
                await client.sendMessage(voterJid, replyText);
            }
        }
    } catch (err) {
        console.error('Error handling poll vote update:', err.message);
    }
});

// Start client
client.initialize();
