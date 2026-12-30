const pool = require("./db");

// Tables for the Dhana workflow. Kept separate from the main OpTrack
// customers / transactions / stock tables.
async function createDhanaTables() {
    await pool.query(`
        CREATE TABLE IF NOT EXISTS dhana_customers (
            id              SERIAL PRIMARY KEY,
            name            VARCHAR(255) NOT NULL,
            phone           VARCHAR(30),
            opening_balance NUMERIC(14,2) DEFAULT 0,
            created_at      TIMESTAMP DEFAULT NOW()
        )
    `);
    await pool.query(`ALTER TABLE dhana_customers ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMP`);
    // Names are unique among live customers only, so a deleted name can be reused.
    await pool.query(`DROP INDEX IF EXISTS dhana_customers_name_key`);
    await pool.query(`CREATE UNIQUE INDEX IF NOT EXISTS dhana_customers_live_name_key
                      ON dhana_customers (LOWER(name)) WHERE deleted_at IS NULL`);

    // One row per event. Customer balances and stock are always computed
    // from these rows, so edits and deletes need no reversal logic.
    await pool.query(`
        CREATE TABLE IF NOT EXISTS dhana_entries (
            id          SERIAL PRIMARY KEY,
            entry_type  VARCHAR(20) NOT NULL,
            entry_date  DATE NOT NULL,
            customer_id INTEGER REFERENCES dhana_customers(id),
            weight      NUMERIC(14,2) DEFAULT 0,
            bags        NUMERIC(14,2) DEFAULT 0,
            rate        NUMERIC(14,2) DEFAULT 0,
            total       NUMERIC(14,2) DEFAULT 0,
            paid        NUMERIC(14,2) DEFAULT 0,
            mode        VARCHAR(20),
            notes       TEXT,
            created_at  TIMESTAMP DEFAULT NOW(),
            deleted_at  TIMESTAMP
        )
    `);
}

module.exports = createDhanaTables;
