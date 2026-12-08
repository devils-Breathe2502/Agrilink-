/**
 * AgriLink Database Quick Viewer CLI
 * Run: node view_db.js
 * Prints the latest live records from Supabase / AWS PostgreSQL database.
 */

const path = require('path');
require('dotenv').config({ path: path.resolve(__dirname, '.env') });
const { Pool } = require('pg');

const connStr = process.env.SUPABASE_DATABASE_URL || process.env.DATABASE_URL;

const pool = new Pool({
    connectionString: connStr,
    ssl: { rejectUnauthorized: false },
    connectionTimeoutMillis: 8000
});

async function viewDatabase() {
    console.log('\n======================================================');
    console.log('       🌾 AgriLink PostgreSQL Live Database Viewer      ');
    console.log('======================================================\n');

    try {
        const client = await pool.connect();

        // 1. Customer Orders & OTPs
        console.log('📦 TABLE: customer_orders (Recent Orders & Live OTPs)');
        const orders = await client.query(`
            SELECT order_ref, customer_name, customer_phone, subtotal, delivery_otp, status, 
                   TO_CHAR(created_at, 'DD Mon HH24:MI') as time
            FROM customer_orders
            ORDER BY created_at DESC
            LIMIT 10;
        `);
        if (orders.rows.length === 0) {
            console.log('  (No orders yet)\n');
        } else {
            console.table(orders.rows);
        }

        // 2. Citizens & Registered Users
        console.log('\n👥 TABLE: citizens (Registered Citizen Microservice Profiles)');
        const citizens = await client.query(`
            SELECT id, full_name, mobile_e164, status, 
                   TO_CHAR(created_at, 'DD Mon HH24:MI') as joined_at
            FROM citizens
            ORDER BY created_at DESC
            LIMIT 10;
        `);
        if (citizens.rows.length === 0) {
            console.log('  (No citizens registered yet)\n');
        } else {
            console.table(citizens.rows);
        }

        // 3. Harvest Declarations
        console.log('\n🌾 TABLE: harvest_declarations (Farmer Crop Declarations)');
        const harvests = await client.query(`
            SELECT id, crop_name, quantity_kg, harvest_date, status,
                   TO_CHAR(created_at, 'DD Mon HH24:MI') as declared_at
            FROM harvest_declarations
            ORDER BY created_at DESC
            LIMIT 10;
        `);
        if (harvests.rows.length === 0) {
            console.log('  (No harvest declarations yet)\n');
        } else {
            console.table(harvests.rows);
        }

        // 4. Vehicles Fleet
        console.log('\n🚛 TABLE: vehicles (Registered Logistics Fleet)');
        const vehicles = await client.query(`
            SELECT registration_number, vehicle_class, capacity_kg, owner_name, status, verification_status
            FROM vehicles
            ORDER BY created_at DESC
            LIMIT 10;
        `);
        if (vehicles.rows.length === 0) {
            console.log('  (No vehicles registered yet)\n');
        } else {
            console.table(vehicles.rows);
        }

        // 5. Quality Disputes
        console.log('\n🛡️ TABLE: quality_disputes (Logged Customer Complaints)');
        const disputes = await client.query(`
            SELECT ticket_ref, customer_phone, order_ref, refund_amount, status
            FROM quality_disputes
            ORDER BY created_at DESC
            LIMIT 10;
        `);
        if (disputes.rows.length === 0) {
            console.log('  (No disputes logged yet)\n');
        } else {
            console.table(disputes.rows);
        }

        client.release();
    } catch (err) {
        console.error('❌ Error reading database:', err.message);
    } finally {
        await pool.end();
        console.log('\n======================================================\n');
    }
}

viewDatabase();
