const $ = id => document.getElementById(id);
const modal = id => bootstrap.Modal.getOrCreateInstance($(id));
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;" }[c]));
const n = v => Number(v) || 0;
const qty = v => n(v).toLocaleString("en-IN", { maximumFractionDigits: 2 });
const money = v => (n(v) < 0 ? "-₹" : "₹") + qty(Math.abs(n(v)));
const sum = (rows, key) => rows.reduce((s, r) => s + n(r[key]), 0);
const KG_PER_BAG = 25;   // scrap consumed by one bag of dhana
const scrapUsed = rows => sum(rows.filter(e => e.entry_type === "PRODUCTION"), "bags") * KG_PER_BAG;
const today = () => { const d = new Date(); return new Date(d - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10); };
const showDate = iso => iso.split("-").reverse().join("-");

const TYPES = {
    SCRAP_PURCHASE: { label: "Scrap purchase", badge: "badge-purchase" },
    PRODUCTION:     { label: "Production",     badge: "badge-expense" },
    SALE:           { label: "Bag sale",       badge: "badge-sale" },
    PAYMENT_IN:     { label: "Payment in",     badge: "badge-pay-in" },
    PAYMENT_OUT:    { label: "Payment out",    badge: "badge-pay-out" },
};
const MODES = { CASH: "Cash", COMPANY_PHONEPE: "Company PhonePe", SIVA_PHONEPE: "Siva PhonePe" };

let data = { customers: [], entries: [] };
let tab = "summary";
let entryId = null, entryType = "SCRAP_PURCHASE", mode = null;
let customerId = null;   // customer being edited

async function api(path, method = "GET", body) {
    const res = await fetch("/api/dhana" + path, {
        method,
        headers: { "Content-Type": "application/json" },
        body: body ? JSON.stringify(body) : undefined,
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(json.error || "Request failed");
    return json;
}

async function load() {
    try {
        data = await api("/");
        buildMonths();
        $("spinner").style.display = "none";
        render();
    } catch (err) {
        $("spinner").innerHTML = `<div class="text-danger">${esc(err.message)}</div>`;
    }
}

function buildMonths() {
    const selected = $("month").value;
    const months = [...new Set([today().slice(0, 7), ...data.entries.map(e => e.entry_date.slice(0, 7))])].sort().reverse();
    $("month").innerHTML = months.map(m => {
        const [y, mo] = m.split("-");
        const label = new Date(y, mo - 1, 1).toLocaleString("en-IN", { month: "long", year: "numeric" });
        return `<option value="${m}">${label}</option>`;
    }).join("") + `<option value="all">All time</option>`;
    if (selected) $("month").value = selected;
}

function setTab(name) {
    tab = name;
    document.querySelectorAll("[data-tab]").forEach(b => b.classList.toggle("active", b.dataset.tab === name));
    render();
}

const inPeriod = () => {
    const month = $("month").value;
    return month === "all" ? data.entries : data.entries.filter(e => e.entry_date.startsWith(month));
};

/* ── Rendering ── */
function render() {
    if ($("spinner").style.display !== "none") return;
    ["summary", "entries", "customers"].forEach(t => $("tab-" + t).style.display = t === tab ? "" : "none");
    $("month").style.display = tab === "customers" ? "none" : "";
    if (tab === "summary") renderSummary();
    else if (tab === "entries") renderEntries();
    else renderCustomers();
}

function renderSummary() {
    const rows = inPeriod();
    const of = (list, type) => list.filter(e => e.entry_type === type);
    const scrap = of(rows, "SCRAP_PURCHASE"), made = of(rows, "PRODUCTION"), sold = of(rows, "SALE");

    $("sScrap").textContent      = qty(sum(scrap, "weight")) + " kg";
    $("sScrapAmt").textContent   = money(sum(scrap, "total"));
    $("sProduced").textContent   = qty(sum(made, "bags")) + " bags";
    $("sUsed").textContent       = qty(scrapUsed(rows)) + " kg scrap used";
    $("sSold").textContent       = qty(sum(sold, "bags")) + " bags";
    $("sSoldAmt").textContent    = money(sum(sold, "total"));

    // Stock is always all-time.
    const all = data.entries;
    $("sStock").textContent      = qty(sum(of(all, "PRODUCTION"), "bags") - sum(of(all, "SALE"), "bags")) + " bags";
    const bought = sum(of(all, "SCRAP_PURCHASE"), "weight"), used = scrapUsed(all);
    $("sScrapLeft").textContent  = qty(bought - used) + " kg";
    $("sScrapLeft").classList.toggle("bal-negative", bought < used);
    $("sScrapCalc").textContent  = `${qty(bought)} kg bought − ${qty(used)} kg used (${KG_PER_BAG} kg per bag)`;

    $("sReceive").textContent = money(data.customers.reduce((s, c) => s + Math.max(n(c.balance), 0), 0));
    $("sPay").textContent     = money(data.customers.reduce((s, c) => s + Math.max(-n(c.balance), 0), 0));
}

function entryCard(e, running) {
    const t = TYPES[e.entry_type];
    const detail = [];
    const isMade = e.entry_type === "PRODUCTION";
    if (!isMade && n(e.weight)) detail.push(qty(e.weight) + " kg");
    if (n(e.bags))   detail.push(qty(e.bags) + " bags");
    if (isMade)      detail.push(qty(n(e.bags) * KG_PER_BAG) + " kg scrap used");
    if (n(e.rate))   detail.push("@ " + money(e.rate));
    const pending = n(e.total) - n(e.paid);
    return `
    <div class="card p-3 entry" onclick="openEntry(${e.id})">
        <div class="d-flex justify-content-between align-items-center mb-1">
            <span class="type-badge ${t.badge}">${t.label}</span>
            <div class="d-flex align-items-center gap-1">
                <small class="text-muted">${showDate(e.entry_date)}</small>
                <button type="button" class="btn-icon danger text-danger" title="Delete" onclick="event.stopPropagation(); deleteEntry(${e.id})"><i class="bi bi-trash"></i></button>
            </div>
        </div>
        ${e.entry_type === "PRODUCTION" ? "" : `<div class="fw-semibold text-break">${esc(e.customer_name || "Walk-in")}</div>`}
        <div class="d-flex justify-content-between flex-wrap gap-1">
            <small class="text-muted">${detail.join(" · ")}</small>
            ${e.entry_type === "PRODUCTION" ? "" : `<div class="text-end ms-auto">
                <div class="fw-bold">${money(e.total)}</div>
                <span class="badge rounded-pill bg-light text-dark border">${e.mode ? MODES[e.mode] + (pending ? " " + money(e.paid) : "") : "Unpaid"}</span>
                ${pending > 0 ? `<div><small class="bal-negative">Due ${money(pending)}</small></div>` : ""}
                ${pending < 0 ? `<div><small class="bal-positive">Extra ${money(-pending)}</small></div>` : ""}
            </div>`}
        </div>
        ${e.notes ? `<small class="text-muted text-break">${esc(e.notes)}</small>` : ""}
        ${running === undefined ? "" : `<div class="tx-actions"><small class="text-muted">Balance after</small>${balanceText(running)}</div>`}
    </div>`;
}

function balanceText(balance) {
    const b = Math.round(n(balance) * 100) / 100;
    if (!b) return `<span class="text-muted">Settled</span>`;
    return b > 0 ? `<span class="bal-positive">${money(b)} to receive</span>`
                 : `<span class="bal-negative">${money(-b)} to pay</span>`;
}

const emptyState = text => `<div class="empty-state"><i class="bi bi-inbox"></i><p>${text}</p></div>`;

function renderEntries() {
    const type = $("typeFilter").value;
    const rows = inPeriod().filter(e => !type || e.entry_type === type);
    $("entryList").innerHTML = rows.map(e => entryCard(e)).join("") || emptyState("No entries");
}

function renderCustomers() {
    const q = $("search").value.trim().toLowerCase();
    const rows = data.customers.filter(c => c.name.toLowerCase().includes(q) || (c.phone || "").includes(q));
    $("customerList").innerHTML = rows.map(c => `
        <div class="card p-3 entry" onclick="openLedger(${c.id})">
            <div class="d-flex justify-content-between align-items-center gap-2">
                <div style="min-width:0">
                    <div class="fw-semibold text-truncate">${esc(c.name)}</div>
                    ${c.phone ? `<small class="text-muted">${esc(c.phone)}</small>` : ""}
                </div>
                <div class="text-nowrap">${balanceText(c.balance)}</div>
            </div>
        </div>`).join("") || emptyState("No customers");
}

/* ── Customer account ── */
function openLedger(id) {
    const c = data.customers.find(x => x.id === id);
    const rows = data.entries.filter(e => e.customer_id === id);   // newest first
    let running = n(c.balance);
    const cards = rows.map(e => {
        const after = running;
        const due = n(e.total) - n(e.paid);
        running -= { SALE: due, SCRAP_PURCHASE: -due, PAYMENT_IN: -n(e.paid), PAYMENT_OUT: n(e.paid) }[e.entry_type];
        return entryCard(e, after);
    }).join("");
    $("ledgerName").textContent = c.name;
    $("ledgerBody").innerHTML = `
        <div class="d-flex justify-content-between align-items-center mb-2">
            <span class="fs-5 me-auto">${balanceText(c.balance)}</span>
            <button class="btn btn-sm btn-outline-secondary" onclick="openCustomer(${c.id})"><i class="bi bi-pencil"></i> Edit</button>
            <button class="btn btn-sm btn-outline-danger ms-2" onclick="deleteCustomer(${c.id})"><i class="bi bi-trash"></i> Delete</button>
        </div>
        <div class="d-flex justify-content-between text-muted small mb-3"><span>Opening balance</span>${balanceText(c.opening_balance)}</div>
        <div class="d-flex gap-2 mb-3">
            <button class="btn btn-sm btn-outline-primary w-100" onclick="openEntry(null, 'PAYMENT_IN', ${c.id})">Payment in</button>
            <button class="btn btn-sm btn-outline-primary w-100" onclick="openEntry(null, 'PAYMENT_OUT', ${c.id})">Payment out</button>
        </div>
        ${cards || emptyState("No entries yet")}`;
    modal("ledgerModal").show();
}

/* ── Entry form ── */
function fillCustomers(selected) {
    $("eCustomer").innerHTML = `<option value="">— Walk-in / none —</option>`
        + data.customers.map(c => `<option value="${c.id}">${esc(c.name)}</option>`).join("");
    $("eCustomer").value = selected || "";
}

function setType(type) {
    entryType = type;
    document.querySelectorAll("[data-type]").forEach(b => b.classList.toggle("active", b.dataset.type === type));
    document.querySelectorAll("#entryModal [data-for]").forEach(el => el.style.display = el.dataset.for.split(" ").includes(type) ? "" : "none");
    $("rateLabel").textContent   = type === "SALE" ? "Rate per bag ₹" : "Rate per kg ₹";
    $("paidLabel").textContent   = type === "SALE" ? "Received now ₹" : type === "SCRAP_PURCHASE" ? "Paid now ₹" : "Amount ₹";
    autoTotal();
}

function setMode(value) {
    mode = value;
    document.querySelectorAll("[data-mode]").forEach(b => b.classList.toggle("active", b.dataset.mode === value));
}

function autoTotal() {
    const quantity = entryType === "SALE" ? n($("eBags").value) : n($("eWeight").value);
    const rate = n($("eRate").value);
    if ((entryType === "SALE" || entryType === "SCRAP_PURCHASE") && quantity && rate)
        $("eTotal").value = Math.round(quantity * rate * 100) / 100;
}

function openEntry(id = null, type = "SCRAP_PURCHASE", forCustomer = null) {
    const e = data.entries.find(x => x.id === id);
    entryId = id;
    $("entryForm").reset();
    fillCustomers(e ? e.customer_id : forCustomer);
    $("eDate").value = e ? e.entry_date : today();
    const set = (el, v) => $(el).value = n(v) ? n(v) : "";
    set("eWeight", e?.weight); set("eBags", e?.bags); set("eRate", e?.rate);
    $("eNotes").value = e?.notes || "";
    setType(e ? e.entry_type : type);
    set("eTotal", e?.total); set("ePaid", e?.paid);   // after setType: keep a hand-edited total
    setMode(e?.mode || null);
    $("entryTitle").textContent = e ? "Edit entry" : "New entry";
    $("deleteBtn").style.display = e ? "" : "none";
    modal("ledgerModal").hide();
    modal("entryModal").show();
}

async function saveEntry(event) {
    event.preventDefault();
    const btn = $("saveEntryBtn");
    btn.disabled = true;   // no double-submit
    try {
        await api("/entries" + (entryId ? "/" + entryId : ""), entryId ? "PUT" : "POST", {
            entry_type: entryType,
            entry_date: $("eDate").value,
            customer_id: $("eCustomer").value || null,
            weight: $("eWeight").value,
            bags: $("eBags").value,
            rate: $("eRate").value,
            total: $("eTotal").value,
            paid: $("ePaid").value,
            mode,
            notes: $("eNotes").value,
        });
        modal("entryModal").hide();
        await load();
    } catch (err) {
        alert(err.message);
    } finally {
        btn.disabled = false;
    }
}

async function deleteEntry(id = entryId) {
    if (!confirm("Delete this entry?")) return;
    const owner = data.entries.find(e => e.id === id)?.customer_id;
    try {
        await api("/entries/" + id, "DELETE");
        modal("entryModal").hide();
        await load();
        if (owner && $("ledgerModal").classList.contains("show")) openLedger(owner);
    } catch (err) {
        alert(err.message);
    }
}

async function deleteCustomer(id) {
    const c = data.customers.find(x => x.id === id);
    const count = data.entries.filter(e => e.customer_id === id).length;
    if (!confirm(`Delete ${c.name}` + (count ? ` and their ${count} entries? Stock and money totals will change.` : "?"))) return;
    try {
        await api("/customers/" + id, "DELETE");
        modal("ledgerModal").hide();
        await load();
    } catch (err) {
        alert(err.message);
    }
}

/* ── Customer form (can open on top of the entry form) ── */
function openCustomer(id = null) {
    const c = data.customers.find(x => x.id === id);
    customerId = id;
    $("cName").value    = c?.name || "";
    $("cPhone").value   = c?.phone || "";
    $("cOpening").value = c && n(c.opening_balance) ? n(c.opening_balance) : "";
    $("customerTitle").textContent = c ? "Edit customer" : "New customer";
    modal("ledgerModal").hide();
    modal("customerModal").show();
}

async function saveCustomer(event) {
    event.preventDefault();
    const btn = $("saveCustomerBtn");
    btn.disabled = true;
    try {
        const saved = await api("/customers" + (customerId ? "/" + customerId : ""), customerId ? "PUT" : "POST", {
            name: $("cName").value,
            phone: $("cPhone").value,
            opening_balance: $("cOpening").value,
        });
        modal("customerModal").hide();
        await load();
        if ($("entryModal").classList.contains("show")) fillCustomers(saved.id);
    } catch (err) {
        alert(err.message);
    } finally {
        btn.disabled = false;
    }
}

load();
