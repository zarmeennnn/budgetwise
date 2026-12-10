/**
 * BudgetWise — Plan smarter. Spend wiser.
 * Local data layer (vanilla ES6+, no server, no libraries).
 *
 * This file replaces the PHP + MySQL back end. Everything is kept in
 * the browser's localStorage, and the same "endpoints" the PHP version
 * had (transactions, budgets, categories, summary) are answered here,
 * with the same JSON shapes, validation rules and status codes, so the
 * page script (app.js) works exactly as before.
 *
 *  1. Constants and small helpers
 *  2. Storage (load / save the database, session)
 *  3. Password hashing (PBKDF2 through the Web Crypto API)
 *  4. Accounts (register, login, logout, current user)
 *  5. Validation (mirrors the PHP server-side checks)
 *  6. Budget maths (status, alerts, overview)
 *  7. Endpoint handlers
 *  8. Request router
 *  9. Backup export / import and demo data
 *
 * Note: data lives only in this browser on this device. Passwords are
 * salted and hashed, but anyone with access to the browser profile can
 * read the stored budgets. See README.md for details.
 */
(() => {
    'use strict';

    /* =================================================================
     *  1. Constants and small helpers
     * ================================================================= */

    const DB_KEY      = 'budgetwise:db';
    const SESSION_KEY = 'budgetwise:session';
    const DB_VERSION  = 1;

    const BUDGET_WARNING_PERCENT = 70;   // progress bar turns amber
    const BUDGET_ALERT_PERCENT   = 80;   // "nearly at your limit" alert
    const BUDGET_LIMIT_PERCENT   = 100;  // limit reached or exceeded (red)
    const MAX_AMOUNT_CENTS       = 9999999999; // 99,999,999.99, as DECIMAL(10,2)

    const NAME_MAX_LENGTH     = 100;
    const EMAIL_MAX_LENGTH    = 190;
    const PASSWORD_MIN_LENGTH = 8;
    const PASSWORD_MAX_LENGTH = 72;
    const DESCRIPTION_MAX     = 255;
    const CATEGORY_NAME_MAX   = 50;
    const DEFAULT_CATEGORY_COLOR = '#6B7280';
    const DEFAULT_PER_PAGE = 10;
    const MAX_PER_PAGE     = 100;
    const RECENT_LIMIT     = 5;

    const PBKDF2_ITERATIONS = 210000;

    /**
     * Currencies BudgetWise can show, with the locale used to format them.
     * Every amount is shown in Pakistani rupees (Rs 1,250.00). Accounts
     * saved with another currency code are shown in rupees too.
     * Amounts are stored as plain numbers; the currency only changes how
     * they are shown (no conversion).
     */
    const CURRENCIES = {
        PKR: { label: 'Pakistani rupee', locale: 'en-PK' },
    };
    const DEFAULT_CURRENCY = 'PKR';
    const formatters = new Map();

    /** Format an amount in a currency, always with 2 decimals (e.g. "Rs 1,250.00"). */
    function formatMoney(value, currency = DEFAULT_CURRENCY) {
        const code = Object.prototype.hasOwnProperty.call(CURRENCIES, currency) ? currency : DEFAULT_CURRENCY;
        if (!formatters.has(code)) {
            let formatter;
            try {
                formatter = new Intl.NumberFormat(CURRENCIES[code].locale, { style: 'currency', currency: code, minimumFractionDigits: 2, maximumFractionDigits: 2 });
            } catch (err) {
                formatter = new Intl.NumberFormat(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
            }
            formatters.set(code, formatter);
        }
        return formatters.get(code).format(Number(value) || 0);
    }

    /** The logged-in user's currency code (for messages built here). */
    const activeCurrency = () => currentUser()?.currency || DEFAULT_CURRENCY;

    /** Copied to every new account, like the seeded rows in schema.sql. */
    const DEFAULT_CATEGORIES = [
        { name: 'Salary',        type: 'income',  color: '#0F766E' },
        { name: 'Freelance',     type: 'income',  color: '#14B8A6' },
        { name: 'Rent',          type: 'expense', color: '#B45309' },
        { name: 'Food',          type: 'expense', color: '#EA580C' },
        { name: 'Transport',     type: 'expense', color: '#2563EB' },
        { name: 'Entertainment', type: 'expense', color: '#9333EA' },
        { name: 'Bills',         type: 'expense', color: '#DC2626' },
        { name: 'Shopping',      type: 'expense', color: '#DB2777' },
        { name: 'Health',        type: 'expense', color: '#16A34A' },
    ];

    /** Error thrown by the data layer; app.js reads status, message and field errors. */
    class StoreError extends Error {
        constructor(message, status, fieldErrors = {}) {
            super(message);
            this.status = status;
            this.fieldErrors = fieldErrors;
        }
    }

    const success = (data = null, message = '') => ({ success: true, data, ...(message ? { message } : {}) });
    const fail = (message, status, fieldErrors = {}) => { throw new StoreError(message, status, fieldErrors); };

    const nowIso = () => new Date().toISOString();
    const toCents = (amountString) => Math.round(Number(amountString) * 100);
    const fromCents = (cents) => Math.round(cents) / 100;
    const round1 = (value) => Math.round(value * 10) / 10;
    const pad2 = (n) => String(n).padStart(2, '0');

    /** First and last day of a month as YYYY-MM-DD strings. */
    function monthRange(month, year) {
        const lastDay = new Date(year, month, 0).getDate();
        return [`${year}-${pad2(month)}-01`, `${year}-${pad2(month)}-${pad2(lastDay)}`];
    }

    function todayParts() {
        const now = new Date();
        return { month: now.getMonth() + 1, year: now.getFullYear() };
    }

    /** Case-insensitive "contains" that treats the search text literally. */
    const containsText = (haystack, needle) => String(haystack || '').toLocaleLowerCase().includes(needle.toLocaleLowerCase());

    /* =================================================================
     *  2. Storage
     * ================================================================= */

    function emptyDatabase() {
        return {
            version: DB_VERSION,
            nextId: { users: 1, categories: 1, transactions: 1, budgets: 1 },
            users: [],
            categories: [],
            transactions: [],
            budgets: [],
        };
    }

    function storageAvailable() {
        try {
            const probe = '__bw_probe__';
            localStorage.setItem(probe, probe);
            localStorage.removeItem(probe);
            return true;
        } catch (err) {
            return false;
        }
    }

    /** Read the whole database. Always read fresh, so several open tabs stay in step. */
    function loadDb() {
        let raw = null;
        try {
            raw = localStorage.getItem(DB_KEY);
        } catch (err) {
            fail('This browser is blocking local storage, so BudgetWise cannot save data. Allow site data and reload.', 500);
        }
        if (!raw) return emptyDatabase();
        try {
            const db = JSON.parse(raw);
            if (!db || db.version !== DB_VERSION || !Array.isArray(db.users)) throw new Error('bad shape');
            return db;
        } catch (err) {
            fail('Saved data could not be read. Import a backup or clear site data to start again.', 500);
        }
        return emptyDatabase();
    }

    function saveDb(db) {
        try {
            localStorage.setItem(DB_KEY, JSON.stringify(db));
        } catch (err) {
            fail('The browser’s storage is full or blocked, so the change was not saved.', 507);
        }
    }

    /** Hand out the next id for a table, like AUTO_INCREMENT. */
    function nextId(db, table) {
        const id = db.nextId[table] || 1;
        db.nextId[table] = id + 1;
        return id;
    }

    function readSession() {
        try {
            const session = JSON.parse(localStorage.getItem(SESSION_KEY) || 'null');
            return session && Number.isInteger(session.userId) ? session : null;
        } catch (err) {
            return null;
        }
    }

    /** Start a fresh session with a new random id (the "session regeneration" of the PHP version). */
    function writeSession(userId) {
        const bytes = crypto.getRandomValues(new Uint8Array(16));
        const sessionId = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
        localStorage.setItem(SESSION_KEY, JSON.stringify({ userId, sessionId, startedAt: nowIso() }));
    }

    /* =================================================================
     *  3. Password hashing
     * ================================================================= */

    const toBase64 = (buffer) => btoa(String.fromCharCode(...new Uint8Array(buffer)));
    const fromBase64 = (text) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

    function requireCrypto() {
        if (!window.crypto || !window.crypto.subtle) {
            fail('This browser does not support secure password hashing. Open BudgetWise in an up-to-date browser.', 500);
        }
    }

    /** PBKDF2-SHA-256 hash of a password with the given salt. Returns base64. */
    async function derivePasswordHash(password, saltBytes, iterations) {
        requireCrypto();
        const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits']);
        const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: saltBytes, iterations }, key, 256);
        return toBase64(bits);
    }

    async function hashPassword(password) {
        const salt = crypto.getRandomValues(new Uint8Array(16));
        const hash = await derivePasswordHash(password, salt, PBKDF2_ITERATIONS);
        return { password_hash: hash, password_salt: toBase64(salt), password_iterations: PBKDF2_ITERATIONS };
    }

    /** Compare in constant time, so timing does not reveal how much of the hash matched. */
    function safeEqual(a, b) {
        if (a.length !== b.length) return false;
        let diff = 0;
        for (let i = 0; i < a.length; i += 1) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
        return diff === 0;
    }

    async function verifyPassword(password, user) {
        const hash = await derivePasswordHash(password, fromBase64(user.password_salt), user.password_iterations);
        return safeEqual(hash, user.password_hash);
    }

    /* =================================================================
     *  4. Accounts
     * ================================================================= */

    const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    const normaliseEmail = (email) => String(email || '').trim().toLowerCase();

    function copyDefaultCategories(db, userId) {
        DEFAULT_CATEGORIES.forEach((category) => {
            db.categories.push({ id: nextId(db, 'categories'), user_id: userId, ...category });
        });
    }

    /**
     * Create an account and log it in.
     * input: { name, email, password, confirm_password }
     * Throws StoreError 422 with field errors when the input is invalid.
     */
    async function register(input) {
        const name     = String(input.name || '').trim();
        const email    = normaliseEmail(input.email);
        const password = String(input.password || '');
        const confirm  = String(input.confirm_password || '');
        const errors   = {};

        if (!name) errors.name = 'Please enter your name.';
        else if (name.length > NAME_MAX_LENGTH) errors.name = `Name must be ${NAME_MAX_LENGTH} characters or fewer.`;

        if (!email) errors.email = 'Please enter your email address.';
        else if (email.length > EMAIL_MAX_LENGTH || !EMAIL_PATTERN.test(email)) errors.email = 'Please enter a valid email address.';

        if (password.length < PASSWORD_MIN_LENGTH) errors.password = `Password must be at least ${PASSWORD_MIN_LENGTH} characters.`;
        else if (password.length > PASSWORD_MAX_LENGTH) errors.password = `Password must be ${PASSWORD_MAX_LENGTH} characters or fewer.`;

        if (!confirm) errors.confirm_password = 'Please confirm your password.';
        else if (confirm !== password) errors.confirm_password = 'Passwords do not match.';

        if (!errors.email && loadDb().users.some((user) => user.email === email)) {
            errors.email = 'An account with this email already exists.';
        }
        if (Object.keys(errors).length) fail('Please fix the highlighted fields below.', 422, errors);

        const secret = await hashPassword(password);

        // Re-read after the (slow) hash, in case another tab saved meanwhile.
        const db = loadDb();
        if (db.users.some((user) => user.email === email)) {
            fail('Please fix the highlighted fields below.', 422, { email: 'An account with this email already exists.' });
        }
        const user = { id: nextId(db, 'users'), name, email, ...secret, created_at: nowIso() };
        db.users.push(user);
        copyDefaultCategories(db, user.id);
        saveDb(db);
        writeSession(user.id);
        return publicUser(user);
    }

    /** Check the email and password and start a session. Same message for both failures. */
    async function login(emailInput, password) {
        const email = normaliseEmail(emailInput);
        const errors = {};
        if (!email) errors.email = 'Please enter your email address.';
        if (!password) errors.password = 'Please enter your password.';
        if (Object.keys(errors).length) fail('Please fill in both fields.', 422, errors);

        const user = loadDb().users.find((candidate) => candidate.email === email);
        const valid = user ? await verifyPassword(String(password), user) : false;
        if (!valid) fail('That email and password combination is not correct.', 401);

        writeSession(user.id);
        return publicUser(user);
    }

    function logout() {
        try { localStorage.removeItem(SESSION_KEY); } catch (err) { /* storage blocked */ }
        try { sessionStorage.removeItem('bw-period'); } catch (err) { /* storage blocked */ }
    }

    const publicUser = (user) => ({
        id: user.id,
        name: user.name,
        email: user.email,
        currency: Object.prototype.hasOwnProperty.call(CURRENCIES, user.currency) ? user.currency : DEFAULT_CURRENCY,
        created_at: user.created_at,
    });

    /** Save the logged-in user's display currency (one of CURRENCIES). */
    function setCurrency(code) {
        if (!Object.prototype.hasOwnProperty.call(CURRENCIES, code)) fail('Please choose one of the listed currencies.', 422, { currency: 'Unknown currency.' });
        const userId = requireUserId();
        const db = loadDb();
        db.users.find((u) => u.id === userId).currency = code;
        saveDb(db);
        return code;
    }

    /** The logged-in user, or null (also null when their account no longer exists). */
    function currentUser() {
        const session = readSession();
        if (!session) return null;
        let db;
        try { db = loadDb(); } catch (err) { return null; }
        const user = db.users.find((candidate) => candidate.id === session.userId);
        return user ? publicUser(user) : null;
    }

    /** Every endpoint starts here: the logged-in user's id, or 401. */
    function requireUserId() {
        const user = currentUser();
        if (!user) fail('Your session has ended. Please log in again.', 401);
        return user.id;
    }

    /* =================================================================
     *  5. Validation (same rules as the PHP API)
     * ================================================================= */

    const parseType = (value) => (value === 'income' || value === 'expense' ? value : null);

    function parsePositiveInt(value) {
        const text = String(value ?? '').trim();
        if (!/^\d+$/.test(text)) return null;
        const number = Number(text);
        return number >= 1 && Number.isSafeInteger(number) ? number : null;
    }

    function parseIntInRange(value, min, max) {
        const text = String(value ?? '').trim();
        if (!/^-?\d+$/.test(text)) return null;
        const number = Number(text);
        return number >= min && number <= max ? number : null;
    }

    /** A positive amount with at most 2 decimals, in cents; null when invalid. */
    function parseAmountCents(value) {
        const text = typeof value === 'number' ? String(value) : String(value ?? '').trim();
        if (!/^\d{1,8}(\.\d{1,2})?$/.test(text)) return null;
        const cents = toCents(text);
        return cents > 0 && cents <= MAX_AMOUNT_CENTS ? cents : null;
    }

    /** A real calendar date in YYYY-MM-DD between 2000 and 2100; null when invalid. */
    function parseDate(value) {
        if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
        const [year, month, day] = value.split('-').map(Number);
        const date = new Date(year, month - 1, day);
        const real = date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day;
        return real && year >= 2000 && year <= 2100 ? value : null;
    }

    /** Month and year from query params, defaulting to this month; 422 when out of range. */
    function readPeriod(params) {
        const today = todayParts();
        const month = parseIntInRange(params.month ?? today.month, 1, 12);
        const year  = parseIntInRange(params.year ?? today.year, 2000, 2100);
        if (month === null || year === null) fail('Please choose a valid month and year.', 422);
        return { month, year };
    }

    function requireId(params) {
        const id = parsePositiveInt(params.id);
        if (id === null) fail('A valid id is required.', 400);
        return id;
    }

    /* =================================================================
     *  6. Budget maths
     * ================================================================= */

    /** none (no limit), ok (<70%), warning (70-99%), over (100%+). */
    function budgetStatus(percent) {
        if (percent === null) return 'none';
        if (percent >= BUDGET_LIMIT_PERCENT) return 'over';
        if (percent >= BUDGET_WARNING_PERCENT) return 'warning';
        return 'ok';
    }

    /** null, near (80-99%), reached (exactly 100%) or exceeded (over 100%). */
    function budgetAlertLevel(percent) {
        if (percent === null) return null;
        if (percent > BUDGET_LIMIT_PERCENT) return 'exceeded';
        if (percent >= BUDGET_LIMIT_PERCENT) return 'reached';
        if (percent >= BUDGET_ALERT_PERCENT) return 'near';
        return null;
    }

    function budgetAlertMessage(budget) {
        const name = budget.category_name;
        if (budget.alert === 'near') return `${name} is at ${budget.percent}% of its monthly budget.`;
        if (budget.alert === 'reached') return `${name} has reached its monthly budget.`;
        if (budget.alert === 'exceeded') {
            return `${name} is over budget by ${formatMoney(Math.abs(budget.remaining), activeCurrency())}.`;
        }
        return null;
    }

    const userCategories   = (db, userId) => db.categories.filter((c) => c.user_id === userId);
    const userTransactions = (db, userId) => db.transactions.filter((t) => t.user_id === userId);
    const findCategory     = (db, userId, id) => db.categories.find((c) => c.id === id && c.user_id === userId) || null;

    /** Budget progress for every expense category in a month, sorted by name. */
    function budgetOverview(db, userId, month, year) {
        const [firstDay, lastDay] = monthRange(month, year);
        const spentByCategory = new Map();
        userTransactions(db, userId)
            .filter((t) => t.type === 'expense' && t.transaction_date >= firstDay && t.transaction_date <= lastDay)
            .forEach((t) => spentByCategory.set(t.category_id, (spentByCategory.get(t.category_id) || 0) + t.amount_cents));

        return userCategories(db, userId)
            .filter((c) => c.type === 'expense')
            .sort((a, b) => a.name.localeCompare(b.name))
            .map((category) => {
                const budget = db.budgets.find((b) => b.user_id === userId && b.category_id === category.id && b.month === month && b.year === year);
                const limitCents = budget ? budget.limit_cents : null;
                const spentCents = spentByCategory.get(category.id) || 0;
                const percent = limitCents ? round1((spentCents / limitCents) * 100) : null;
                return {
                    budget_id: budget ? budget.id : null,
                    category_id: category.id,
                    category_name: category.name,
                    color: category.color,
                    monthly_limit: limitCents !== null ? fromCents(limitCents) : null,
                    spent: fromCents(spentCents),
                    remaining: limitCents !== null ? fromCents(limitCents - spentCents) : null,
                    percent,
                    status: budgetStatus(percent),
                    alert: budgetAlertLevel(percent),
                };
            });
    }

    /** Only budgets that need an alert, each with its message, most used first. */
    function budgetAlerts(overview) {
        return overview
            .filter((b) => b.alert !== null)
            .sort((a, b) => b.percent - a.percent)
            .map((b) => ({ ...b, message: budgetAlertMessage(b) }));
    }

    /** One category's budget row for the month of a date (for alerts after saving). */
    function categoryBudget(db, userId, categoryId, date) {
        const year = Number(date.slice(0, 4));
        const month = Number(date.slice(5, 7));
        const row = budgetOverview(db, userId, month, year).find((b) => b.category_id === categoryId);
        return row ? { ...row, message: budgetAlertMessage(row) } : null;
    }

    /* =================================================================
     *  7. Endpoint handlers
     * ================================================================= */

    /** A stored transaction joined with its category, in the API shape. */
    function formatTransaction(db, t) {
        const category = db.categories.find((c) => c.id === t.category_id) || { name: 'Unknown', color: DEFAULT_CATEGORY_COLOR };
        return {
            id: t.id,
            type: t.type,
            amount: fromCents(t.amount_cents),
            description: t.description,
            transaction_date: t.transaction_date,
            created_at: t.created_at,
            category_id: t.category_id,
            category_name: category.name,
            category_color: category.color,
        };
    }

    /* ---- categories ------------------------------------------------- */

    const categoriesEndpoint = {
        GET(userId, { params }) {
            const db = loadDb();
            let list = userCategories(db, userId);
            if (params.type) {
                const type = parseType(params.type);
                if (!type) fail('Type must be "income" or "expense".', 422);
                list = list.filter((c) => c.type === type);
            }
            const counts = new Map();
            userTransactions(db, userId).forEach((t) => counts.set(t.category_id, (counts.get(t.category_id) || 0) + 1));
            // Income first, then expense; alphabetical inside each.
            list.sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name) : a.type === 'income' ? -1 : 1));
            return success(list.map((c) => ({ id: c.id, name: c.name, type: c.type, color: c.color, transaction_count: counts.get(c.id) || 0 })));
        },

        POST(userId, { body }) {
            const errors = validateCategory(body, true);
            if (Object.keys(errors).length) fail('Please fix the highlighted fields.', 422, errors);
            const db = loadDb();
            const name = String(body.name).trim();
            const type = body.type;
            if (userCategories(db, userId).some((c) => c.type === type && c.name.toLowerCase() === name.toLowerCase())) {
                fail(`You already have an ${type} category called "${name}".`, 409, { name: 'This name is already used.' });
            }
            const category = { id: nextId(db, 'categories'), user_id: userId, name, type, color: String(body.color || DEFAULT_CATEGORY_COLOR).toUpperCase() };
            db.categories.push(category);
            saveDb(db);
            return success({ id: category.id, name, type, color: category.color, transaction_count: 0 }, 'Category created.');
        },

        PUT(userId, { params, body }) {
            const id = requireId(params);
            const db = loadDb();
            const category = findCategory(db, userId, id);
            if (!category) fail('Category not found.', 404);
            const errors = validateCategory(body, false);
            if (Object.keys(errors).length) fail('Please fix the highlighted fields.', 422, errors);
            const name = String(body.name).trim();
            if (userCategories(db, userId).some((c) => c.id !== id && c.type === category.type && c.name.toLowerCase() === name.toLowerCase())) {
                fail(`You already have a category called "${name}".`, 409, { name: 'This name is already used.' });
            }
            category.name = name;
            category.color = String(body.color || category.color).toUpperCase();
            saveDb(db);
            return success({ id, name, type: category.type, color: category.color }, 'Category updated.');
        },

        DELETE(userId, { params }) {
            const id = requireId(params);
            const db = loadDb();
            if (!findCategory(db, userId, id)) fail('Category not found.', 404);
            const used = userTransactions(db, userId).filter((t) => t.category_id === id).length;
            if (used > 0) fail(`This category is used by ${used} transaction(s). Move or delete them first.`, 409);
            db.categories = db.categories.filter((c) => c.id !== id);
            db.budgets = db.budgets.filter((b) => b.category_id !== id); // ON DELETE CASCADE
            saveDb(db);
            return success({ id }, 'Category deleted.');
        },
    };

    function validateCategory(input, isNew) {
        const errors = {};
        const name = String(input.name ?? '').trim();
        const color = String(input.color ?? '').trim();
        if (!name) errors.name = 'Please enter a category name.';
        else if (name.length > CATEGORY_NAME_MAX) errors.name = `Category name must be ${CATEGORY_NAME_MAX} characters or fewer.`;
        if (color && !/^#[0-9A-Fa-f]{6}$/.test(color)) errors.color = 'Colour must be a hex value like #0E6E5C.';
        if (isNew && !parseType(input.type)) errors.type = 'Please choose income or expense.';
        return errors;
    }

    /* ---- transactions ----------------------------------------------- */

    const SORTERS = {
        date: (a, b) => a.transaction_date.localeCompare(b.transaction_date),
        amount: (a, b) => a.amount - b.amount,
        category: (a, b) => a.category_name.localeCompare(b.category_name),
        description: (a, b) => (a.description || '').localeCompare(b.description || ''),
    };

    /** Validate a transaction payload. Returns { clean, errors }. */
    function validateTransaction(db, userId, input) {
        const errors = {};
        const type = parseType(input.type);
        const categoryId = parsePositiveInt(input.category_id);
        const amountCents = parseAmountCents(input.amount);
        const date = parseDate(input.transaction_date);
        const description = String(input.description ?? '').trim();

        if (!type) errors.type = 'Please choose income or expense.';

        const category = categoryId !== null ? findCategory(db, userId, categoryId) : null;
        if (!category) errors.category_id = 'Please choose one of your categories.';
        else if (type && category.type !== type) errors.category_id = `"${category.name}" is an ${category.type} category. Pick a matching category.`;

        if (amountCents === null) errors.amount = 'Enter an amount greater than 0 with up to 2 decimals.';
        if (!date) errors.transaction_date = 'Please enter a valid date.';
        if (description.length > DESCRIPTION_MAX) errors.description = `Note must be ${DESCRIPTION_MAX} characters or fewer.`;

        return { clean: { type, category_id: categoryId, amount_cents: amountCents, transaction_date: date, description }, errors };
    }

    /** The saved transaction plus its category's budget status (for 80% / over-limit toasts). */
    function transactionResponse(db, userId, stored) {
        const transaction = formatTransaction(db, stored);
        const budget = transaction.type === 'expense' ? categoryBudget(db, userId, transaction.category_id, transaction.transaction_date) : null;
        return { transaction, budget };
    }

    /** Apply the list filters; 422 with field errors when one is invalid. */
    function filterTransactions(db, userId, params) {
        const errors = {};
        let rows = userTransactions(db, userId).map((t) => formatTransaction(db, t));

        const search = String(params.search || '').trim().slice(0, 100);
        if (search) rows = rows.filter((t) => containsText(t.description, search) || containsText(t.category_name, search));

        if (params.type) {
            const type = parseType(params.type);
            if (!type) errors.type = 'Type must be income or expense.';
            rows = rows.filter((t) => t.type === type);
        }

        if (params.category_id) {
            const categoryId = parsePositiveInt(params.category_id);
            if (categoryId === null) errors.category_id = 'Unknown category.';
            rows = rows.filter((t) => t.category_id === categoryId);
        }

        const dateFrom = params.date_from ? parseDate(params.date_from) : '';
        const dateTo = params.date_to ? parseDate(params.date_to) : '';
        if (dateFrom === null) errors.date_from = 'Please enter a valid date.';
        if (dateTo === null) errors.date_to = 'Please enter a valid date.';
        if (!Object.keys(errors).length && dateFrom && dateTo && dateFrom > dateTo) {
            errors.date_to = 'The end date must be on or after the start date.';
        }
        if (Object.keys(errors).length) fail('Please check the filters.', 422, errors);

        if (dateFrom) rows = rows.filter((t) => t.transaction_date >= dateFrom);
        if (dateTo) rows = rows.filter((t) => t.transaction_date <= dateTo);
        return rows;
    }

    const transactionsEndpoint = {
        GET(userId, { params }) {
            const db = loadDb();

            if (params.id !== undefined) {
                const id = requireId(params);
                const stored = userTransactions(db, userId).find((t) => t.id === id);
                if (!stored) fail('Transaction not found.', 404);
                return success(formatTransaction(db, stored));
            }

            const rows = filterTransactions(db, userId, params);

            const sortKey = Object.prototype.hasOwnProperty.call(SORTERS, params.sort) ? params.sort : 'date';
            const order = String(params.order || 'desc').toLowerCase() === 'asc' ? 'asc' : 'desc';
            const direction = order === 'asc' ? 1 : -1;
            // Secondary sort by id keeps the order stable between pages.
            rows.sort((a, b) => direction * (SORTERS[sortKey](a, b) || a.id - b.id));

            const perPage = Math.min(MAX_PER_PAGE, Math.max(1, parseInt(params.per_page, 10) || DEFAULT_PER_PAGE));
            const total = rows.length;
            const totalPages = Math.max(1, Math.ceil(total / perPage));
            const page = Math.min(Math.max(1, parseInt(params.page, 10) || 1), totalPages);

            const sumCents = (type) => rows.filter((t) => t.type === type).reduce((sum, t) => sum + toCents(t.amount), 0);

            return success({
                items: rows.slice((page - 1) * perPage, page * perPage),
                pagination: { page, per_page: perPage, total, total_pages: totalPages },
                totals: { income: fromCents(sumCents('income')), expense: fromCents(sumCents('expense')) },
                sort: { sort: sortKey, order },
            });
        },

        POST(userId, { body }) {
            const db = loadDb();
            const { clean, errors } = validateTransaction(db, userId, body);
            if (Object.keys(errors).length) fail('Please fix the highlighted fields.', 422, errors);
            const stored = { id: nextId(db, 'transactions'), user_id: userId, ...clean, created_at: nowIso() };
            db.transactions.push(stored);
            saveDb(db);
            return success(transactionResponse(db, userId, stored), 'Transaction added.');
        },

        PUT(userId, { params, body }) {
            const id = requireId(params);
            const db = loadDb();
            const stored = userTransactions(db, userId).find((t) => t.id === id);
            if (!stored) fail('Transaction not found.', 404);
            const { clean, errors } = validateTransaction(db, userId, body);
            if (Object.keys(errors).length) fail('Please fix the highlighted fields.', 422, errors);
            Object.assign(stored, clean);
            saveDb(db);
            return success(transactionResponse(db, userId, stored), 'Transaction updated.');
        },

        DELETE(userId, { params }) {
            const id = requireId(params);
            const db = loadDb();
            const before = db.transactions.length;
            db.transactions = db.transactions.filter((t) => !(t.id === id && t.user_id === userId));
            if (db.transactions.length === before) fail('Transaction not found.', 404);
            saveDb(db);
            return success({ id }, 'Transaction deleted.');
        },
    };

    /* ---- budgets ---------------------------------------------------- */

    const budgetsEndpoint = {
        GET(userId, { params }) {
            const { month, year } = readPeriod(params);
            const overview = budgetOverview(loadDb(), userId, month, year);
            const withLimit = overview.filter((b) => b.monthly_limit !== null);
            const sum = (key) => fromCents(withLimit.reduce((total, b) => total + toCents(b[key]), 0));
            return success({
                month,
                year,
                budgets: overview,
                alerts: budgetAlerts(overview),
                totals: { limit: sum('monthly_limit'), spent: sum('spent') },
            });
        },

        /** Set or change the limit for one category and month (an upsert). */
        POST(userId, { body }) {
            const db = loadDb();
            const errors = {};
            const categoryId = parsePositiveInt(body.category_id);
            const limitCents = parseAmountCents(body.monthly_limit);
            const month = parseIntInRange(body.month, 1, 12);
            const year = parseIntInRange(body.year, 2000, 2100);

            const category = categoryId !== null ? findCategory(db, userId, categoryId) : null;
            if (!category) errors.category_id = 'Please choose one of your categories.';
            else if (category.type !== 'expense') errors.category_id = 'Budgets can only be set for expense categories.';
            if (limitCents === null) errors.monthly_limit = 'Enter a limit greater than 0 with up to 2 decimals.';
            if (month === null) errors.month = 'Please choose a month from 1 to 12.';
            if (year === null) errors.year = 'Please choose a valid year.';
            if (Object.keys(errors).length) fail('Please fix the highlighted fields.', 422, errors);

            let budget = db.budgets.find((b) => b.user_id === userId && b.category_id === categoryId && b.month === month && b.year === year);
            const created = !budget;
            if (created) {
                budget = { id: nextId(db, 'budgets'), user_id: userId, category_id: categoryId, limit_cents: limitCents, month, year };
                db.budgets.push(budget);
            } else {
                budget.limit_cents = limitCents;
            }
            saveDb(db);
            return success(categoryBudget(db, userId, categoryId, `${year}-${pad2(month)}-01`), created ? 'Budget saved.' : 'Budget updated.');
        },

        DELETE(userId, { params }) {
            const id = requireId(params);
            const db = loadDb();
            const before = db.budgets.length;
            db.budgets = db.budgets.filter((b) => !(b.id === id && b.user_id === userId));
            if (db.budgets.length === before) fail('Budget not found.', 404);
            saveDb(db);
            return success({ id }, 'Budget removed.');
        },
    };

    /* ---- summary (dashboard) ---------------------------------------- */

    const summaryEndpoint = {
        GET(userId, { params }) {
            const { month, year } = readPeriod(params);
            const [firstDay, lastDay] = monthRange(month, year);
            const db = loadDb();

            const inMonth = userTransactions(db, userId)
                .filter((t) => t.transaction_date >= firstDay && t.transaction_date <= lastDay);

            const incomeCents = inMonth.filter((t) => t.type === 'income').reduce((s, t) => s + t.amount_cents, 0);
            const expenseCents = inMonth.filter((t) => t.type === 'expense').reduce((s, t) => s + t.amount_cents, 0);
            const balance = fromCents(incomeCents - expenseCents);

            const recent = [...inMonth]
                .sort((a, b) => b.transaction_date.localeCompare(a.transaction_date) || b.id - a.id)
                .slice(0, RECENT_LIMIT)
                .map((t) => formatTransaction(db, t));

            const overview = budgetOverview(db, userId, month, year);
            const atRisk = overview
                .filter((b) => b.percent !== null && b.percent >= BUDGET_WARNING_PERCENT)
                .sort((a, b) => b.percent - a.percent);

            const byCategory = new Map();
            inMonth.filter((t) => t.type === 'expense').forEach((t) => byCategory.set(t.category_id, (byCategory.get(t.category_id) || 0) + t.amount_cents));
            const breakdown = [...byCategory.entries()]
                .map(([categoryId, cents]) => {
                    const category = db.categories.find((c) => c.id === categoryId) || { name: 'Unknown', color: DEFAULT_CATEGORY_COLOR };
                    return { category_id: categoryId, category_name: category.name, color: category.color, total: fromCents(cents) };
                })
                .sort((a, b) => b.total - a.total);

            return success({
                month,
                year,
                totals: {
                    income: fromCents(incomeCents),
                    expenses: fromCents(expenseCents),
                    balance,
                    savings_rate: incomeCents > 0 ? round1(((incomeCents - expenseCents) / incomeCents) * 100) : null,
                    transaction_count: inMonth.length,
                },
                recent,
                budgets_at_risk: atRisk,
                alerts: budgetAlerts(overview),
                by_category: breakdown,
            });
        },
    };

    /* =================================================================
     *  8. Request router
     * ================================================================= */

    const ENDPOINTS = {
        transactions: transactionsEndpoint,
        budgets: budgetsEndpoint,
        categories: categoriesEndpoint,
        summary: summaryEndpoint,
    };

    /**
     * Answer a request the way the PHP API did.
     * endpoint: "transactions" or "transactions?id=7" (the PHP version's
     * api/transactions.php), plus summary, budgets and categories.
     * Resolves with { success, data, message } or rejects with StoreError.
     */
    async function request(endpoint, { method = 'GET', params = null, body = null } = {}) {
        const [path, query = ''] = String(endpoint).split('?');
        const allParams = { ...Object.fromEntries(new URLSearchParams(query)) };
        Object.entries(params || {}).forEach(([key, value]) => {
            if (value !== '' && value !== null && value !== undefined) allParams[key] = String(value);
        });

        const handlers = Object.prototype.hasOwnProperty.call(ENDPOINTS, path) ? ENDPOINTS[path] : null;
        if (!handlers) fail('Unknown endpoint.', 404);
        const handler = handlers[method.toUpperCase()];
        if (!handler) fail('This request method is not supported here.', 405);

        const userId = requireUserId();
        return handler(userId, { params: allParams, body: body && typeof body === 'object' ? body : {} });
    }

    /* =================================================================
     *  9. Backup export / import and demo data
     * ================================================================= */

    /** The current user's categories, transactions and budgets as a JSON-ready object. */
    function exportBackup() {
        const userId = requireUserId();
        const db = loadDb();
        const user = db.users.find((u) => u.id === userId);
        const categories = userCategories(db, userId);
        const ref = new Map(categories.map((c, index) => [c.id, index]));
        return {
            app: 'BudgetWise',
            format: 1,
            exported_at: nowIso(),
            account: { name: user.name, email: user.email, currency: publicUser(user).currency },
            categories: categories.map(({ name, type, color }) => ({ name, type, color })),
            transactions: userTransactions(db, userId).map((t) => ({
                category: ref.get(t.category_id), type: t.type, amount: fromCents(t.amount_cents).toFixed(2),
                description: t.description, transaction_date: t.transaction_date, created_at: t.created_at,
            })),
            budgets: db.budgets.filter((b) => b.user_id === userId).map((b) => ({
                category: ref.get(b.category_id), monthly_limit: fromCents(b.limit_cents).toFixed(2), month: b.month, year: b.year,
            })),
        };
    }

    /**
     * Replace the current user's data with a backup made by exportBackup().
     * Every row is validated; nothing changes if any of it is invalid.
     */
    function importBackup(backup) {
        const userId = requireUserId();
        if (!backup || backup.app !== 'BudgetWise' || backup.format !== 1
            || !Array.isArray(backup.categories) || !Array.isArray(backup.transactions) || !Array.isArray(backup.budgets)) {
            fail('This file is not a BudgetWise backup.', 422);
        }

        const db = loadDb();
        const categories = backup.categories.map((c, index) => {
            const errors = validateCategory(c, true);
            if (Object.keys(errors).length) fail(`Category ${index + 1} in the backup is invalid.`, 422);
            return { id: nextId(db, 'categories'), user_id: userId, name: String(c.name).trim(), type: c.type, color: String(c.color || DEFAULT_CATEGORY_COLOR).toUpperCase() };
        });

        const transactions = backup.transactions.map((t, index) => {
            const category = categories[t.category];
            const amountCents = parseAmountCents(t.amount);
            const date = parseDate(t.transaction_date);
            const description = String(t.description ?? '').trim();
            if (!category || category.type !== t.type || amountCents === null || !date || description.length > DESCRIPTION_MAX) {
                fail(`Transaction ${index + 1} in the backup is invalid.`, 422);
            }
            return { id: nextId(db, 'transactions'), user_id: userId, type: t.type, category_id: category.id, amount_cents: amountCents, transaction_date: date, description, created_at: typeof t.created_at === 'string' ? t.created_at : nowIso() };
        });

        const seen = new Set();
        const budgets = backup.budgets.map((b, index) => {
            const category = categories[b.category];
            const limitCents = parseAmountCents(b.monthly_limit);
            const month = parseIntInRange(b.month, 1, 12);
            const year = parseIntInRange(b.year, 2000, 2100);
            const key = `${b.category}:${year}:${month}`;
            if (!category || category.type !== 'expense' || limitCents === null || month === null || year === null || seen.has(key)) {
                fail(`Budget ${index + 1} in the backup is invalid.`, 422);
            }
            seen.add(key);
            return { id: nextId(db, 'budgets'), user_id: userId, category_id: category.id, limit_cents: limitCents, month, year };
        });

        db.categories = db.categories.filter((c) => c.user_id !== userId).concat(categories);
        db.transactions = db.transactions.filter((t) => t.user_id !== userId).concat(transactions);
        db.budgets = db.budgets.filter((b) => b.user_id !== userId).concat(budgets);
        const backupCurrency = backup.account && backup.account.currency;
        if (Object.prototype.hasOwnProperty.call(CURRENCIES, backupCurrency)) {
            db.users.find((u) => u.id === userId).currency = backupCurrency;
        }
        saveDb(db);
        return { categories: categories.length, transactions: transactions.length, budgets: budgets.length };
    }

    /** Delete the current account and everything in it, then log out. */
    function deleteAccount() {
        const userId = requireUserId();
        const db = loadDb();
        db.users = db.users.filter((u) => u.id !== userId);
        db.categories = db.categories.filter((c) => c.user_id !== userId);
        db.transactions = db.transactions.filter((t) => t.user_id !== userId);
        db.budgets = db.budgets.filter((b) => b.user_id !== userId);
        saveDb(db);
        logout();
    }

    const DEMO_EMAIL = 'demo@budgetwise.local';
    const DEMO_PASSWORD = 'demo1234';

    /**
     * Log in to a demo account filled with three months of sample
     * transactions and budgets. Created the first time it is used.
     */
    async function startDemo() {
        const existing = loadDb().users.find((u) => u.email === DEMO_EMAIL);
        if (existing) return login(DEMO_EMAIL, DEMO_PASSWORD);

        const user = await register({ name: 'Alex Morgan', email: DEMO_EMAIL, password: DEMO_PASSWORD, confirm_password: DEMO_PASSWORD });
        const db = loadDb();
        const byName = Object.fromEntries(userCategories(db, user.id).map((c) => [c.name, c]));
        const today = new Date();

        // [day, category, amount, note]; days past today in the current month are skipped.
        // Amounts in Pakistani rupees.
        const plan = [
            [1, 'Salary', 150000, 'Monthly salary'], [1, 'Rent', 45000, 'Apartment rent'],
            [3, 'Food', 6200, 'Weekly groceries'], [4, 'Transport', 3500, 'Petrol'],
            [6, 'Bills', 8450, 'Electricity'], [8, 'Entertainment', 1100, 'Streaming subscription'],
            [9, 'Food', 4800, 'Dinner with friends'], [10, 'Freelance', 35000, 'Logo design project'],
            [11, 'Shopping', 9500, 'Eid shoes'], [12, 'Food', 6650, 'Weekly groceries'],
            [14, 'Health', 2800, 'Pharmacy'], [15, 'Bills', 4500, 'Internet'],
            [17, 'Entertainment', 3200, 'Cinema tickets'], [18, 'Food', 5900, 'Weekly groceries'],
            [20, 'Transport', 1850, 'Careem ride'], [22, 'Shopping', 4700, 'Birthday gift'],
            [24, 'Food', 1950, 'Lunch out'], [26, 'Freelance', 15000, 'Website copy edits'],
            [27, 'Food', 6300, 'Weekly groceries'], [28, 'Bills', 2200, 'Mobile package'],
        ];
        const limits = { Rent: 47000, Food: 30000, Transport: 6000, Entertainment: 5400, Bills: 16500, Shopping: 12000, Health: 7000 };

        for (let back = 2; back >= 0; back -= 1) {
            const base = new Date(today.getFullYear(), today.getMonth() - back, 1);
            const year = base.getFullYear();
            const month = base.getMonth() + 1;
            const lastDay = new Date(year, month, 0).getDate();
            const wobble = 1 + (back - 1) * 0.08; // make each month a little different

            plan.forEach(([day, categoryName, amount, note]) => {
                if (day > lastDay || (back === 0 && day > today.getDate())) return;
                const category = byName[categoryName];
                const scaled = category.type === 'expense' && categoryName !== 'Rent' ? amount * wobble : amount;
                db.transactions.push({
                    id: nextId(db, 'transactions'), user_id: user.id, type: category.type, category_id: category.id,
                    amount_cents: Math.round(scaled * 100), description: note,
                    transaction_date: `${year}-${pad2(month)}-${pad2(day)}`, created_at: nowIso(),
                });
            });
            Object.entries(limits).forEach(([categoryName, limit]) => {
                db.budgets.push({ id: nextId(db, 'budgets'), user_id: user.id, category_id: byName[categoryName].id, limit_cents: limit * 100, month, year });
            });
        }
        saveDb(db);
        return user;
    }

    window.BudgetWiseStore = Object.freeze({
        StoreError,
        storageAvailable,
        register,
        login,
        logout,
        currentUser,
        request,
        exportBackup,
        importBackup,
        deleteAccount,
        startDemo,
        setCurrency,
        formatMoney,
        currencies: Object.freeze(Object.fromEntries(Object.entries(CURRENCIES).map(([code, info]) => [code, info.label]))),
        limits: { PASSWORD_MIN_LENGTH, PASSWORD_MAX_LENGTH, NAME_MAX_LENGTH, EMAIL_MAX_LENGTH },
    });
})();
