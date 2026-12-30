const express = require("express");
const router  = express.Router();
const pool    = require("../db/db");
const createDhanaTables = require("../db/dhana-schema");

const TYPES = ["SCRAP_PURCHASE", "PRODUCTION", "SALE", "PAYMENT_IN", "PAYMENT_OUT"];
const MODES = ["CASH", "COMPANY_PHONEPE", "SIVA_PHONEPE"];

// The Netlify function never runs initDB, so create the tables on first use.
let ready;
router.use(async (_req, res, next) => {
    try {
        ready = ready || createDhanaTables();
        await ready;
        next();
    } catch (err) {
        ready = null;
        console.log(err.message);
        res.status(500).json({ error: "Database not ready" });
    }
});

const handle = fn => async (req, res) => {
    try {
        await fn(req, res);
    } catch (err) {
        if (err.status) return res.status(err.status).json({ error: err.message });
        console.log(err.message);
        res.status(500).json({ error: "Server error" });
    }
};

const fail = (message, status = 400) => { throw Object.assign(new Error(message), { status }); };

const num = v => {
    const n = v === "" || v == null ? 0 : Number(v);
    if (!Number.isFinite(n) || n < 0) fail("Numbers must be zero or more");
    return Math.round(n * 100) / 100;
};

// Balance: positive = customer owes us, negative = we owe them.
const CUSTOMERS_SQL = `
    SELECT c.id, c.name, c.phone, c.opening_balance,
           c.opening_balance + COALESCE(SUM(CASE e.entry_type
               WHEN 'SALE'           THEN   e.total - e.paid
               WHEN 'SCRAP_PURCHASE' THEN -(e.total - e.paid)
               WHEN 'PAYMENT_IN'     THEN  -e.paid
               WHEN 'PAYMENT_OUT'    THEN   e.paid
               ELSE 0 END), 0) AS balance
    FROM dhana_customers c
    LEFT JOIN dhana_entries e ON e.customer_id = c.id AND e.deleted_at IS NULL
    WHERE c.deleted_at IS NULL
    GROUP BY c.id
    ORDER BY c.name
`;

const ENTRY_SQL = `
    SELECT e.id, e.entry_type, TO_CHAR(e.entry_date, 'YYYY-MM-DD') AS entry_date,
           e.customer_id, c.name AS customer_name,
           e.weight, e.bags, e.rate, e.total, e.paid, e.mode, e.notes
    FROM dhana_entries e
    LEFT JOIN dhana_customers c ON c.id = e.customer_id
    WHERE e.deleted_at IS NULL
`;

/* ── Everything the page needs. The dataset is small, so filtering is done client-side. ── */
router.get("/", handle(async (_req, res) => {
    const [customers, entries] = await Promise.all([
        pool.query(CUSTOMERS_SQL),
        pool.query(ENTRY_SQL + " ORDER BY e.entry_date DESC, e.id DESC"),
    ]);
    res.json({ customers: customers.rows, entries: entries.rows });
}));

/* ── Customers ── */
function customerFields(body) {
    const name = (body.name || "").trim();
    if (!name) fail("Customer name is required");
    const opening = Number(body.opening_balance || 0);
    if (!Number.isFinite(opening)) fail("Opening balance must be a number");
    return [name, (body.phone || "").trim() || null, opening];
}

const duplicateName = err => {
    if (err.code === "23505") fail("A customer with this name already exists");
    throw err;
};

router.post("/customers", handle(async (req, res) => {
    const result = await pool.query(
        "INSERT INTO dhana_customers (name, phone, opening_balance) VALUES ($1,$2,$3) RETURNING *",
        customerFields(req.body)
    ).catch(duplicateName);
    res.json(result.rows[0]);
}));

router.put("/customers/:id", handle(async (req, res) => {
    const result = await pool.query(
        "UPDATE dhana_customers SET name=$1, phone=$2, opening_balance=$3 WHERE id=$4 AND deleted_at IS NULL RETURNING *",
        [...customerFields(req.body), parseInt(req.params.id)]
    ).catch(duplicateName);
    if (!result.rows.length) fail("Customer not found", 404);
    res.json(result.rows[0]);
}));

// Removes the customer together with their entries, in one statement.
router.delete("/customers/:id", handle(async (req, res) => {
    const result = await pool.query(
        `WITH gone AS (
             UPDATE dhana_customers SET deleted_at=NOW() WHERE id=$1 AND deleted_at IS NULL RETURNING id
         ), entries AS (
             UPDATE dhana_entries SET deleted_at=NOW()
             WHERE customer_id IN (SELECT id FROM gone) AND deleted_at IS NULL
         )
         SELECT id FROM gone`,
        [parseInt(req.params.id)]
    );
    if (!result.rows.length) fail("Customer not found", 404);
    res.json({ success: true });
}));

/* ── Entries ── */
async function entryFields(body) {
    const type = body.entry_type;
    if (!TYPES.includes(type)) fail("Unknown entry type");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(body.entry_date || "")) fail("Date is required");

    const isPayment = type === "PAYMENT_IN" || type === "PAYMENT_OUT";
    const isTrade   = type === "SCRAP_PURCHASE" || type === "SALE";

    // Only keep the fields that mean something for this type.
    const weight = type === "SCRAP_PURCHASE" ? num(body.weight) : 0;
    const bags   = type === "SALE" || type === "PRODUCTION" ? num(body.bags) : 0;
    const rate   = isTrade ? num(body.rate) : 0;
    const paid   = type === "PRODUCTION" ? 0 : num(body.paid);
    const total  = isTrade ? num(body.total) : isPayment ? paid : 0;

    if (type === "SCRAP_PURCHASE" && !weight) fail("Enter the scrap weight");
    if ((type === "SALE" || type === "PRODUCTION") && !bags) fail("Enter the number of bags");
    if (isTrade && !total) fail("Enter the total amount");
    if (isPayment && !paid) fail("Enter the amount");
    if (paid && !MODES.includes(body.mode)) fail("Choose Cash, Company PhonePe or Siva PhonePe");

    let customerId = null;
    if (type !== "PRODUCTION" && body.customer_id) {
        customerId = parseInt(body.customer_id);
        const found = await pool.query("SELECT 1 FROM dhana_customers WHERE id=$1 AND deleted_at IS NULL", [customerId]);
        if (!found.rows.length) fail("Customer not found");
    }
    if (!customerId) {
        if (isPayment) fail("Choose a customer");
        if (isTrade && paid !== total) fail("Choose a customer, or pay the full amount");
    }

    return [type, body.entry_date, customerId, weight, bags, rate, total, paid,
            paid ? body.mode : null, (body.notes || "").trim() || null];
}

router.post("/entries", handle(async (req, res) => {
    const fields = await entryFields(req.body);
    const result = await pool.query(
        `INSERT INTO dhana_entries
         (entry_type, entry_date, customer_id, weight, bags, rate, total, paid, mode, notes)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
        fields
    );
    res.json(result.rows[0]);
}));

router.put("/entries/:id", handle(async (req, res) => {
    const fields = await entryFields(req.body);
    const result = await pool.query(
        `UPDATE dhana_entries SET entry_type=$1, entry_date=$2, customer_id=$3, weight=$4, bags=$5,
                rate=$6, total=$7, paid=$8, mode=$9, notes=$10
         WHERE id=$11 AND deleted_at IS NULL RETURNING id`,
        [...fields, parseInt(req.params.id)]
    );
    if (!result.rows.length) fail("Entry not found", 404);
    res.json(result.rows[0]);
}));

router.delete("/entries/:id", handle(async (req, res) => {
    const result = await pool.query(
        "UPDATE dhana_entries SET deleted_at=NOW() WHERE id=$1 AND deleted_at IS NULL RETURNING id",
        [parseInt(req.params.id)]
    );
    if (!result.rows.length) fail("Entry not found", 404);
    res.json({ success: true });
}));

module.exports = router;
