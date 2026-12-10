/**
 * BudgetWise — Plan smarter. Spend wiser.
 * Front-end script (vanilla ES6+, no libraries).
 *
 *  1. Helpers (DOM building, formatting)
 *  2. API client (calls the local data layer in store.js)
 *  3. Toasts
 *  4. Theme toggle, mobile sidebar and account menu
 *  5. Month selector
 *  6. Dialogs (transaction form, delete confirmation)
 *  7. Shared renderers (states, transaction list, progress bars, alerts)
 *  8. Dashboard page
 *  9. Transactions page
 * 10. Budgets page
 * 11. Login and register pages
 * 12. Backup export / import
 * 13. Start-up
 *
 * There is no server: store.js keeps the data in localStorage and
 * answers the same requests the PHP API used to.
 *
 * User data is always written with textContent (never innerHTML), so
 * notes and category names can't inject HTML.
 */
(() => {
    'use strict';

    const config = { currency: 'USD', ...(window.BudgetWise || {}) };
    const store = window.BudgetWiseStore;
    const prefersReducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

    /* =================================================================
     *  1. Helpers
     * ================================================================= */

    const $  = (selector, root = document) => root.querySelector(selector);
    const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));

    /**
     * Create an element. props: class, text, html (trusted constants
     * only), style (object, supports --custom-properties), on{Event}
     * handlers; any other key becomes an attribute.
     */
    function el(tag, props = {}, ...children) {
        const node = document.createElement(tag);
        Object.entries(props).forEach(([key, value]) => {
            if (value === null || value === undefined || value === false) return;
            if (key === 'class') node.className = value;
            else if (key === 'text') node.textContent = value;
            else if (key === 'html') node.innerHTML = value;
            else if (key === 'style') Object.entries(value).forEach(([prop, val]) => node.style.setProperty(prop.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`), val));
            else if (key.startsWith('on') && typeof value === 'function') node.addEventListener(key.slice(2).toLowerCase(), value);
            else node.setAttribute(key, value === true ? '' : value);
        });
        children.flat().forEach((child) => {
            if (child === null || child === undefined || child === false) return;
            node.append(child instanceof Node ? child : document.createTextNode(String(child)));
        });
        return node;
    }

    /** Fixed SVG icons (constant markup, safe for innerHTML). */
    const ICONS = {
        edit: '<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" focusable="false"><path d="M4 20h4L19 9l-4-4L4 16zM13.5 6.5l4 4" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/></svg>',
        trash: '<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" focusable="false"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
        empty: '<svg viewBox="0 0 48 48" width="48" height="48" aria-hidden="true" focusable="false"><rect x="6" y="12" width="36" height="28" rx="6" fill="none" stroke="currentColor" stroke-width="2.5"/><path d="M14 30l6-6 5 4 9-9" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/></svg>',
        warning: '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" focusable="false"><path d="M12 3l10 18H2zM12 10v5M12 18v.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    };

    /** Amounts are shown in the currency the user picked (US dollar or Pakistani rupee). */
    const currency = store.currentUser()?.currency || config.currency;
    const formatMoney = (value) => store.formatMoney(value, currency);

    /** "2026-12-05" -> "5 Dec 2026" in the user's locale (no time-zone shift). */
    function formatDate(isoDate) {
        const [year, month, day] = String(isoDate).split('-').map(Number);
        if (!year || !month || !day) return isoDate;
        return new Date(year, month - 1, day).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
    }

    /** Today's date as YYYY-MM-DD in local time. */
    function todayIso() {
        const now = new Date();
        return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    }

    function debounce(fn, wait = 300) {
        let timer;
        return (...args) => {
            clearTimeout(timer);
            timer = setTimeout(() => fn(...args), wait);
        };
    }

    /** Show a spinner and block repeat clicks on a submit button while a request runs. */
    function setBusy(button, busy) {
        if (!button) return;
        if (!button.dataset.idleLabel) button.dataset.idleLabel = button.textContent.trim();
        button.disabled = busy;
        button.setAttribute('aria-busy', String(busy));
        button.replaceChildren(...(busy
            ? [el('span', { class: 'spinner', 'aria-hidden': 'true' }), ' Saving…']
            : [button.dataset.idleLabel]));
    }

    /* =================================================================
     *  2. API client
     * ================================================================= */

    class ApiError extends Error {
        constructor(message, status, fieldErrors = {}) {
            super(message);
            this.status = status;
            this.fieldErrors = fieldErrors;
        }
    }

    /**
     * Ask the local data layer (store.js) for data. Endpoint names and
     * response shapes are the same as the old PHP API, so the pages
     * below did not need to change. Sends the user to the login page
     * when the session has ended, and throws ApiError with the message
     * (and field errors) on failure.
     */
    async function api(endpoint, { method = 'GET', params = null, body = null } = {}) {
        try {
            // Send a copy, so the store can never change the caller's objects.
            return await store.request(endpoint, { method, params, body: body ? JSON.parse(JSON.stringify(body)) : null });
        } catch (error) {
            if (error instanceof store.StoreError) {
                if (error.status === 401) window.location.replace('login.html');
                throw new ApiError(error.message, error.status, error.fieldErrors);
            }
            console.error('BudgetWise data error:', error);
            throw new ApiError('Something went wrong while reading your data. Please try again.', 500);
        }
    }

    /* =================================================================
     *  3. Toasts
     * ================================================================= */

    /** Show a short notification. type: success | error | warning | danger | info. */
    function showToast(message, type = 'success') {
        const region = $('#toast-region');
        if (!region || !message) return;

        const closeButton = el('button', { type: 'button', class: 'toast__close', 'aria-label': 'Dismiss notification', text: '×' });
        const toast = el('div', { class: `toast toast--${type}` }, el('span', { class: 'toast__message', text: message }), closeButton);

        const remove = () => toast.remove();
        closeButton.addEventListener('click', remove);
        region.append(toast);
        setTimeout(remove, type === 'success' || type === 'info' ? 4500 : 8000);
    }

    /** Toast for a budget that reached 80% or its limit after a save. */
    function toastBudgetAlert(budget) {
        if (!budget || !budget.alert || !budget.message) return;
        showToast(budget.message, budget.alert === 'near' ? 'warning' : 'danger');
    }

    /* =================================================================
     *  4. Theme toggle and mobile sidebar
     * ================================================================= */

    const THEME_KEY = 'bw-theme';

    function currentTheme() {
        return document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light';
    }

    function applyTheme(theme) {
        document.documentElement.setAttribute('data-theme', theme);
        const nextLabel = theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme';
        $$('[data-theme-toggle]').forEach((button) => {
            button.setAttribute('aria-label', nextLabel);
            button.setAttribute('title', nextLabel);
        });
    }

    function initThemeToggle() {
        applyTheme(currentTheme());
        $$('[data-theme-toggle]').forEach((button) => {
            button.addEventListener('click', () => {
                const theme = currentTheme() === 'dark' ? 'light' : 'dark';
                applyTheme(theme);
                try { localStorage.setItem(THEME_KEY, theme); } catch (err) { /* storage blocked */ }
            });
        });

        // Follow the system setting live until the user picks a theme themselves.
        window.matchMedia('(prefers-color-scheme: dark)').addEventListener?.('change', (event) => {
            let saved = null;
            try { saved = localStorage.getItem(THEME_KEY); } catch (err) { /* storage blocked */ }
            if (!saved) applyTheme(event.matches ? 'dark' : 'light');
        });
    }

    function initSidebar() {
        const sidebar  = $('#sidebar');
        const toggle   = $('[data-sidebar-toggle]');
        const backdrop = $('[data-sidebar-close]');
        if (!sidebar || !toggle || !backdrop) return;

        const setOpen = (open) => {
            sidebar.classList.toggle('is-open', open);
            syncInert();
            backdrop.hidden = !open;
            toggle.setAttribute('aria-expanded', String(open));
            toggle.setAttribute('aria-label', open ? 'Close navigation' : 'Open navigation');
            if (open) $('a', sidebar)?.focus();
        };

        // On small screens the closed drawer is off-canvas: keep its links out of the tab order.
        const mobile = window.matchMedia('(max-width: 900px)');
        const syncInert = () => { sidebar.inert = mobile.matches && !sidebar.classList.contains('is-open'); };
        mobile.addEventListener?.('change', syncInert);
        syncInert();

        toggle.addEventListener('click', () => setOpen(!sidebar.classList.contains('is-open')));
        backdrop.addEventListener('click', () => setOpen(false));
        document.addEventListener('keydown', (event) => {
            if (event.key === 'Escape' && sidebar.classList.contains('is-open')) {
                setOpen(false);
                toggle.focus();
            }
        });
    }

    /** Show the logged-in user's name and wire up "Log out" and "Delete account". */
    function initAccount() {
        const user = store.currentUser();
        if (!user) return;

        const firstName = user.name.split(/\s+/)[0];
        $$('[data-user-name]').forEach((node) => { node.textContent = user.name; });
        $$('[data-user-first-name]').forEach((node) => { node.textContent = firstName; });
        $$('[data-user-initial]').forEach((node) => { node.textContent = user.name.charAt(0).toLocaleUpperCase(); });

        $$('[data-logout]').forEach((button) => {
            button.addEventListener('click', () => {
                store.logout();
                window.location.replace('login.html?logged_out=1');
            });
        });

        // Currency picker: saved on the account, then the page redraws every amount.
        $$('[data-currency]').forEach((select) => {
            select.replaceChildren(...Object.entries(store.currencies).map(([code, label]) => el('option', { value: code, text: label })));
            select.value = user.currency;
            select.addEventListener('change', () => {
                try {
                    store.setCurrency(select.value);
                    window.location.reload();
                } catch (error) {
                    select.value = user.currency;
                    showToast(error.message, 'error');
                }
            });
        });

        $$('[data-delete-account]').forEach((button) => {
            button.addEventListener('click', async () => {
                const confirmed = await confirmAction(
                    'Delete your account?',
                    `Your account (${user.email}) and every transaction, category and budget in it will be removed from this browser. Export a backup first if you want to keep them. This can’t be undone.`,
                    'Delete account',
                );
                if (!confirmed) return;
                try {
                    store.deleteAccount();
                    window.location.replace('register.html');
                } catch (error) {
                    showToast(error.message, 'error');
                }
            });
        });
    }

    /* =================================================================
     *  5. Month selector
     *  The chosen month lives in the URL (?period=YYYY-MM) and in
     *  sessionStorage, so it survives moving between pages.
     * ================================================================= */

    const PERIOD_KEY = 'bw-period';
    const PERIOD_PATTERN = /^(\d{4})-(0[1-9]|1[0-2])$/;

    function currentMonthPeriod() {
        return todayIso().slice(0, 7);
    }

    function readInitialPeriod() {
        const fromUrl = new URLSearchParams(window.location.search).get('period');
        if (fromUrl && PERIOD_PATTERN.test(fromUrl)) return fromUrl;
        let saved = null;
        try { saved = sessionStorage.getItem(PERIOD_KEY); } catch (err) { /* storage blocked */ }
        return saved && PERIOD_PATTERN.test(saved) ? saved : currentMonthPeriod();
    }

    /** "2026-12" -> { month: 12, year: 2026 } */
    function splitPeriod(period) {
        const [, year, month] = period.match(PERIOD_PATTERN);
        return { month: Number(month), year: Number(year) };
    }

    function shiftPeriod(period, delta) {
        const { month, year } = splitPeriod(period);
        const date = new Date(year, month - 1 + delta, 1);
        return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
    }

    function periodLabel(period) {
        if (period === currentMonthPeriod()) return 'this month';
        const { month, year } = splitPeriod(period);
        return new Date(year, month - 1, 1).toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
    }

    /** Wire up the month picker. onChange(period) runs now and on every change. */
    function initMonthPicker(onChange) {
        const picker = $('[data-month-picker]');
        const input  = picker ? $('input[type="month"]', picker) : null;
        let period   = readInitialPeriod();

        const apply = (next) => {
            if (!PERIOD_PATTERN.test(next)) return;
            period = next;
            if (input) input.value = period;
            try { sessionStorage.setItem(PERIOD_KEY, period); } catch (err) { /* storage blocked */ }

            const url = new URL(window.location.href);
            url.searchParams.set('period', period);
            window.history.replaceState(null, '', url);

            $$('[data-period-label]').forEach((label) => { label.textContent = periodLabel(period); });
            onChange(period);
        };

        if (picker && input) {
            $$('[data-month-step]', picker).forEach((button) => {
                button.addEventListener('click', () => apply(shiftPeriod(period, Number(button.dataset.monthStep))));
            });
            input.addEventListener('change', () => {
                if (PERIOD_PATTERN.test(input.value)) apply(input.value);
                else input.value = period;
            });
        }

        apply(period);
    }

    /* =================================================================
     *  6. Dialogs
     * ================================================================= */

    /** Open a <dialog> modally and return focus to the opener when it closes. */
    function openDialog(dialog) {
        const opener = document.activeElement;
        dialog.addEventListener('close', () => opener?.focus?.(), { once: true });
        dialog.showModal();
    }

    function initDialogCloseButtons() {
        $$('[data-dialog-close]').forEach((button) => {
            button.addEventListener('click', () => button.closest('dialog')?.close());
        });
    }

    /** Ask a yes/no question in the confirm dialog. Resolves true on "Delete". */
    function confirmAction(title, text, confirmLabel = 'Delete') {
        const dialog = $('#confirm-dialog');
        if (!dialog) return Promise.resolve(false);

        $('#confirm-dialog-title', dialog).textContent = title;
        $('#confirm-dialog-text', dialog).textContent = text;
        $('[data-confirm="yes"]', dialog).textContent = confirmLabel;

        return new Promise((resolve) => {
            const finish = (answer) => {
                dialog.removeEventListener('click', onClick);
                dialog.removeEventListener('cancel', onCancel);
                dialog.close();
                resolve(answer);
            };
            const onClick = (event) => {
                const choice = event.target.closest('[data-confirm]')?.dataset.confirm;
                if (choice) finish(choice === 'yes');
            };
            const onCancel = (event) => { event.preventDefault(); finish(false); };

            dialog.addEventListener('click', onClick);
            dialog.addEventListener('cancel', onCancel);
            openDialog(dialog);
            $('[data-confirm="no"]', dialog).focus();
        });
    }

    /** The user's categories, loaded once and shared by every page. */
    let categoriesPromise = null;
    function loadCategories(force = false) {
        if (!categoriesPromise || force) {
            categoriesPromise = api('categories').then((res) => res.data).catch((err) => {
                categoriesPromise = null;
                throw err;
            });
        }
        return categoriesPromise;
    }

    /**
     * Add / edit transaction dialog.
     * onSaved(transaction) runs after a successful save.
     */
    function createTransactionDialog(onSaved) {
        const dialog = $('#transaction-dialog');
        if (!dialog) return null;

        const form           = $('#transaction-form', dialog);
        const title          = $('#transaction-dialog-title', dialog);
        const categorySelect = $('#tx-category', dialog);
        const submitButton   = $('button[type="submit"]', form);
        const formError      = $('[data-form-error]', form);

        const selectedType = () => $('input[name="type"]:checked', form)?.value || 'expense';

        async function fillCategories(type, selectedId = '') {
            categorySelect.replaceChildren(el('option', { value: '', text: 'Loading categories…' }));
            try {
                const categories = (await loadCategories()).filter((category) => category.type === type);
                categorySelect.replaceChildren(
                    el('option', { value: '', text: 'Choose a category' }),
                    ...categories.map((category) => el('option', { value: category.id, text: category.name })),
                );
                categorySelect.value = String(selectedId || '');
            } catch (error) {
                categorySelect.replaceChildren(el('option', { value: '', text: 'Could not load categories' }));
                showFormError(error.message);
            }
        }

        function clearErrors() {
            formError.hidden = true;
            $$('[data-error-for]', form).forEach((node) => { node.hidden = true; node.textContent = ''; });
            $$('[aria-invalid]', form).forEach((node) => node.removeAttribute('aria-invalid'));
        }

        function showFormError(message) {
            formError.textContent = message;
            formError.hidden = false;
        }

        function showFieldErrors(errors) {
            Object.entries(errors).forEach(([field, message]) => {
                const target = $(`[data-error-for="${field}"]`, form);
                if (target) {
                    target.textContent = message;
                    target.hidden = false;
                }
                $$(`[name="${field}"]`, form).forEach((input) => input.setAttribute('aria-invalid', 'true'));
            });
            $('[aria-invalid="true"]', form)?.focus();
        }

        /** Quick checks before sending; the server validates everything again. */
        function validate(values) {
            const errors = {};
            const amount = Number(values.amount);
            if (!values.amount || !Number.isFinite(amount) || amount <= 0) errors.amount = 'Enter an amount greater than 0.';
            else if (!/^\d+(\.\d{1,2})?$/.test(values.amount)) errors.amount = 'Use at most 2 decimals.';
            if (!values.category_id) errors.category_id = 'Please choose a category.';
            if (!values.transaction_date) errors.transaction_date = 'Please choose a date.';
            if (values.description.length > 255) errors.description = 'Keep the note under 255 characters.';
            return errors;
        }

        /** Open empty (add) or filled with a transaction (edit). */
        async function open(transaction = null) {
            form.reset();
            clearErrors();
            form.elements.id.value = transaction ? transaction.id : '';
            title.textContent = transaction ? 'Edit transaction' : 'Add transaction';

            const type = transaction ? transaction.type : 'expense';
            $(`input[name="type"][value="${type}"]`, form).checked = true;
            form.elements.amount.value = transaction ? Number(transaction.amount).toFixed(2) : '';
            form.elements.transaction_date.value = transaction ? transaction.transaction_date : todayIso();
            form.elements.description.value = transaction ? transaction.description : '';

            openDialog(dialog);
            form.elements.amount.focus();
            await fillCategories(type, transaction ? transaction.category_id : '');
        }

        $$('input[name="type"]', form).forEach((radio) => {
            radio.addEventListener('change', () => fillCategories(selectedType()));
        });

        form.addEventListener('submit', async (event) => {
            event.preventDefault();
            clearErrors();

            const values = {
                type: selectedType(),
                amount: form.elements.amount.value.trim(),
                category_id: categorySelect.value,
                transaction_date: form.elements.transaction_date.value,
                description: form.elements.description.value.trim(),
            };

            const errors = validate(values);
            if (Object.keys(errors).length) {
                showFieldErrors(errors);
                return;
            }

            const id = form.elements.id.value;
            setBusy(submitButton, true);
            try {
                const result = await api(id ? `transactions?id=${encodeURIComponent(id)}` : 'transactions', {
                    method: id ? 'PUT' : 'POST',
                    body: values,
                });
                dialog.close();
                showToast(result.message || 'Saved.');
                toastBudgetAlert(result.data.budget);
                loadCategories(true); // transaction counts changed
                onSaved(result.data.transaction);
            } catch (error) {
                showFormError(error.message);
                showFieldErrors(error.fieldErrors || {});
            } finally {
                setBusy(submitButton, false);
            }
        });

        $$('[data-add-transaction]').forEach((button) => button.addEventListener('click', () => open()));

        return { open };
    }

    /** Ask, then delete a transaction. Resolves true when it was deleted. */
    async function deleteTransaction(transaction) {
        const label = transaction.description || transaction.category_name;
        const confirmed = await confirmAction(
            'Delete transaction?',
            `“${label}” (${formatMoney(transaction.amount)} on ${formatDate(transaction.transaction_date)}) will be removed. This can’t be undone.`,
        );
        if (!confirmed) return false;

        try {
            await api(`transactions?id=${encodeURIComponent(transaction.id)}`, { method: 'DELETE' });
            showToast('Transaction deleted.');
            return true;
        } catch (error) {
            showToast(error.message, 'error');
            return false;
        }
    }

    /* =================================================================
     *  7. Shared renderers
     * ================================================================= */

    function emptyState(heading, text, action = null) {
        return el('div', { class: 'empty-state' },
            el('span', { html: ICONS.empty }), el('h3', { text: heading }), el('p', { text }), action);
    }

    function errorState(message, onRetry) {
        return el('div', { class: 'error-state', role: 'alert' },
            el('span', { text: message }),
            el('button', { type: 'button', class: 'btn btn--ghost btn--sm', text: 'Try again', onClick: onRetry }));
    }

    function setLoading(container, busy) {
        container?.setAttribute('aria-busy', String(busy));
    }

    function categoryChip(name, color) {
        return el('span', { class: 'category-chip' },
            el('span', { class: 'category-dot', style: { '--dot-color': color }, 'aria-hidden': 'true' }),
            el('span', { text: name }));
    }

    function signedAmount(transaction) {
        const sign = transaction.type === 'income' ? '+' : '−';
        return el('span', { class: `amount amount--${transaction.type}`, text: `${sign}${formatMoney(transaction.amount)}` });
    }

    /** Progress bar with the right colour and accessible values. */
    function progressBar(percent, status, label) {
        const shown = Math.min(100, Math.max(0, percent || 0));
        const bar = el('div', {
            class: `progress progress--${status}`,
            role: 'progressbar',
            'aria-label': label,
            'aria-valuemin': '0',
            'aria-valuemax': '100',
            'aria-valuenow': String(Math.round(shown)),
            'aria-valuetext': `${percent ?? 0}% used`,
        }, el('div', { class: 'progress__bar' }));
        // Set the width on the next frame so the bar animates in.
        requestAnimationFrame(() => { $('.progress__bar', bar).style.width = `${shown}%`; });
        return bar;
    }

    function statusBadge(budget) {
        const text = { none: 'No limit', ok: 'On track', warning: 'Watch out', over: 'Over limit' }[budget.status];
        return el('span', { class: `badge badge--${budget.status}`, text });
    }

    /** Banner listing every budget at 80%+ (red if any is at or over its limit). */
    function renderAlertBanner(container, alerts) {
        container.replaceChildren();
        if (!alerts || !alerts.length) return;

        const severe = alerts.some((alert) => alert.alert !== 'near');
        container.append(el('div', { class: `alert-banner alert-banner--${severe ? 'danger' : 'warning'}`, role: 'alert' },
            el('span', { html: ICONS.warning }),
            el('div', {},
                el('p', { class: 'alert-banner__title', text: severe ? 'Some budgets are at or over their limit' : 'Some budgets are nearly used up' }),
                el('ul', {}, alerts.map((alert) => el('li', { text: alert.message }))))));
    }

    /* =================================================================
     *  8. Dashboard page
     * ================================================================= */

    function initDashboard() {
        const cards     = $('#summary-cards');
        const recent    = $('#recent-transactions');
        const risk      = $('#budgets-at-risk');
        const breakdown = $('#spending-breakdown');
        const alerts    = $('#dashboard-alerts');
        let period      = currentMonthPeriod();
        let requestId   = 0;

        const dialog = createTransactionDialog(() => load());

        function setStat(key, text, className = '') {
            const node = $(`[data-stat="${key}"]`, cards);
            node.textContent = text;
            node.className = `stat-card__value ${className}`.trim();
        }

        function renderTotals(totals) {
            setStat('income', formatMoney(totals.income));
            setStat('expenses', formatMoney(totals.expenses));
            setStat('balance', formatMoney(totals.balance), totals.balance < 0 ? 'amount--expense' : '');
            setStat('savings_rate', totals.savings_rate === null ? '—' : `${totals.savings_rate}%`, totals.savings_rate < 0 ? 'amount--expense' : '');
            $('[data-stat-note="savings_rate"]', cards).textContent = totals.savings_rate === null
                ? 'Add income to see your savings rate'
                : 'Share of income you kept';
        }

        function renderRecent(items) {
            if (!items.length) {
                recent.replaceChildren(emptyState('No transactions yet', 'Nothing recorded for this month. Add your first income or expense.',
                    el('button', { type: 'button', class: 'btn btn--primary btn--sm', text: 'Add transaction', onClick: () => dialog?.open() })));
                return;
            }
            recent.replaceChildren(el('ul', { class: 'tx-list' }, items.map((tx) => el('li', { class: 'tx-list__item' },
                el('span', { class: 'category-dot', style: { '--dot-color': tx.category_color }, 'aria-hidden': 'true' }),
                el('div', { style: { minWidth: '0' } },
                    el('div', { class: 'tx-list__title', text: tx.description || tx.category_name }),
                    el('div', { class: 'tx-list__meta', text: `${tx.category_name} · ${formatDate(tx.transaction_date)}` })),
                signedAmount(tx)))));
        }

        function renderRisk(items) {
            if (!items.length) {
                risk.replaceChildren(emptyState('All budgets look healthy', 'No category has used 70% or more of its limit this month.'));
                return;
            }
            risk.replaceChildren(el('ul', { class: 'risk-list' }, items.map((budget) => el('li', {},
                el('div', { class: 'risk-list__top' },
                    categoryChip(budget.category_name, budget.color),
                    el('span', { text: `${formatMoney(budget.spent)} of ${formatMoney(budget.monthly_limit)}` })),
                progressBar(budget.percent, budget.status, `${budget.category_name} budget used`)))));
        }

        function renderBreakdown(items) {
            if (!items.length) {
                breakdown.replaceChildren(emptyState('No spending yet', 'Your expenses by category will appear here.'));
                return;
            }
            const max = Math.max(...items.map((item) => item.total));
            breakdown.replaceChildren(el('ul', { class: 'breakdown' }, items.map((item) => el('li', { class: 'breakdown__row' },
                categoryChip(item.category_name, item.color),
                el('div', { class: 'breakdown__track', 'aria-hidden': 'true' },
                    el('div', { class: 'breakdown__fill', style: { width: `${(item.total / max) * 100}%`, '--dot-color': item.color } })),
                el('span', { class: 'amount', text: formatMoney(item.total) })))));
        }

        async function load() {
            const thisRequest = ++requestId;
            const { month, year } = splitPeriod(period);
            [cards, recent, risk, breakdown].forEach((node) => setLoading(node, true));

            try {
                const { data } = await api('summary', { params: { month, year } });
                if (thisRequest !== requestId) return; // a newer month was picked meanwhile
                renderTotals(data.totals);
                renderRecent(data.recent);
                renderRisk(data.budgets_at_risk);
                renderBreakdown(data.by_category);
                renderAlertBanner(alerts, data.alerts);
            } catch (error) {
                if (thisRequest !== requestId) return;
                ['income', 'expenses', 'balance', 'savings_rate'].forEach((key) => setStat(key, '—'));
                [recent, risk, breakdown].forEach((node) => node.replaceChildren(errorState(error.message, load)));
            } finally {
                if (thisRequest === requestId) [cards, recent, risk, breakdown].forEach((node) => setLoading(node, false));
            }
        }

        initMonthPicker((next) => { period = next; load(); });
    }

    /* =================================================================
     *  9. Transactions page
     * ================================================================= */

    function initTransactions() {
        const filtersForm    = $('#transaction-filters');
        const tbody          = $('#transactions-body');
        const tfoot          = $('#transactions-totals');
        const statusText     = $('#pagination-status');
        const perPageSelect  = $('#per-page');
        const filterError    = $('#filter-error');
        const categoryFilter = $('#filter-category');
        let rowCount         = 0;
        let requestId        = 0;

        const state = { search: '', type: '', category_id: '', date_from: '', date_to: '', sort: 'date', order: 'desc', page: 1, per_page: 10 };

        const dialog = createTransactionDialog(() => load());

        async function fillCategoryFilter() {
            try {
                const categories = await loadCategories();
                const groups = ['income', 'expense'].map((type) => el('optgroup', { label: type === 'income' ? 'Income' : 'Expenses' },
                    categories.filter((c) => c.type === type).map((c) => el('option', { value: c.id, text: c.name }))));
                categoryFilter.append(...groups);
            } catch (error) {
                showToast(`Categories could not be loaded: ${error.message}`, 'error');
            }
        }

        function updateSortHeaders() {
            $$('th[data-sort-key]').forEach((th) => {
                if (th.dataset.sortKey === state.sort) th.setAttribute('aria-sort', state.order === 'asc' ? 'ascending' : 'descending');
                else th.removeAttribute('aria-sort');
            });
        }

        function renderRow(tx) {
            const label = tx.description || tx.category_name;
            const editButton = el('button', { type: 'button', class: 'icon-btn', 'aria-label': `Edit ${label}`, title: 'Edit', html: ICONS.edit });
            const deleteButton = el('button', { type: 'button', class: 'icon-btn icon-btn--danger', 'aria-label': `Delete ${label}`, title: 'Delete', html: ICONS.trash });
            editButton.addEventListener('click', () => dialog?.open(tx));
            deleteButton.addEventListener('click', async () => {
                if (await deleteTransaction(tx)) {
                    // Step back a page if this was the last row on it.
                    if (rowCount === 1 && state.page > 1) state.page -= 1;
                    load();
                }
            });

            return el('tr', {},
                el('td', { 'data-cell': 'date', text: formatDate(tx.transaction_date) }),
                el('td', { 'data-cell': 'description', text: tx.description || '—' }),
                el('td', { 'data-cell': 'category' }, categoryChip(tx.category_name, tx.category_color)),
                el('td', { 'data-cell': 'type' }, el('span', { class: `badge badge--${tx.type}`, text: tx.type })),
                el('td', { 'data-cell': 'amount', class: 'num' }, signedAmount(tx)),
                el('td', { 'data-cell': 'actions', class: 'num' }, el('div', { class: 'row-actions' }, editButton, deleteButton)));
        }

        function hasFilters() {
            return Boolean(state.search || state.type || state.category_id || state.date_from || state.date_to);
        }

        function renderTable(data) {
            rowCount = data.items.length;

            if (!rowCount) {
                const content = hasFilters()
                    ? emptyState('No matches', 'No transactions match these filters. Try clearing some of them.')
                    : emptyState('No transactions yet', 'Record your first income or expense to get started.',
                        el('button', { type: 'button', class: 'btn btn--primary btn--sm', text: 'Add transaction', onClick: () => dialog?.open() }));
                tbody.replaceChildren(el('tr', {}, el('td', { colspan: '6' }, content)));
                tfoot.hidden = true;
            } else {
                tbody.replaceChildren(...data.items.map(renderRow));
                $('[data-total="income"]', tfoot).textContent = formatMoney(data.totals.income);
                $('[data-total="expense"]', tfoot).textContent = formatMoney(data.totals.expense);
                tfoot.hidden = false;
            }

            const { page, total_pages: totalPages, total, per_page: perPage } = data.pagination;
            state.page = page;
            const first = total ? (page - 1) * perPage + 1 : 0;
            const last  = Math.min(total, page * perPage);
            statusText.textContent = total ? `Showing ${first}–${last} of ${total} · Page ${page} of ${totalPages}` : 'No transactions to show';
            $('[data-page-step="-1"]').disabled = page <= 1;
            $('[data-page-step="1"]').disabled = page >= totalPages;
        }

        async function load() {
            const thisRequest = ++requestId;
            setLoading(tbody, true);
            filterError.hidden = true;
            updateSortHeaders();

            try {
                const { data } = await api('transactions', { params: state });
                if (thisRequest !== requestId) return;
                renderTable(data);
            } catch (error) {
                if (thisRequest !== requestId) return;
                if (error.status === 422) {
                    filterError.textContent = Object.values(error.fieldErrors).join(' ') || error.message;
                    filterError.hidden = false;
                } else {
                    tbody.replaceChildren(el('tr', {}, el('td', { colspan: '6' }, errorState(error.message, load))));
                }
            } finally {
                if (thisRequest === requestId) setLoading(tbody, false);
            }
        }

        function readFilters() {
            const data = new FormData(filtersForm);
            ['search', 'type', 'category_id', 'date_from', 'date_to'].forEach((key) => { state[key] = String(data.get(key) || '').trim(); });
            state.page = 1;
        }

        const reload = () => { readFilters(); load(); };

        filtersForm.addEventListener('submit', (event) => event.preventDefault());
        filtersForm.addEventListener('change', (event) => { if (event.target.name !== 'search') reload(); });
        $('#filter-search').addEventListener('input', debounce(reload, 350));
        filtersForm.addEventListener('reset', () => setTimeout(reload, 0));

        $$('th[data-sort-key] .sort-btn').forEach((button) => {
            button.addEventListener('click', () => {
                const key = button.closest('th').dataset.sortKey;
                state.order = state.sort === key && state.order === 'desc' ? 'asc' : 'desc';
                state.sort = key;
                state.page = 1;
                load();
            });
        });

        $$('[data-page-step]').forEach((button) => {
            button.addEventListener('click', () => {
                state.page = Math.max(1, state.page + Number(button.dataset.pageStep));
                load();
                $('#transactions-table').scrollIntoView({ behavior: prefersReducedMotion.matches ? 'auto' : 'smooth', block: 'start' });
            });
        });

        perPageSelect.addEventListener('change', () => {
            state.per_page = Number(perPageSelect.value);
            state.page = 1;
            load();
        });

        fillCategoryFilter();
        load();
    }

    /* =================================================================
     * 10. Budgets page
     * ================================================================= */

    function initBudgets() {
        const grid    = $('#budget-grid');
        const alerts  = $('#budget-alerts');
        const summary = $('#budget-summary');
        let period    = currentMonthPeriod();
        let requestId = 0;

        function renderSummary(totals) {
            $('[data-budget-total="limit"]', summary).textContent = formatMoney(totals.limit);
            $('[data-budget-total="spent"]', summary).textContent = formatMoney(totals.spent);

            const percent = totals.limit > 0 ? Math.round((totals.spent / totals.limit) * 1000) / 10 : 0;
            const status  = percent >= 100 ? 'over' : percent >= 70 ? 'warning' : 'ok';
            const bar     = $('[data-budget-total="progress"]', summary);
            bar.className = `progress progress--${status}`;
            bar.setAttribute('aria-valuenow', String(Math.min(100, Math.round(percent))));
            bar.setAttribute('aria-valuetext', `${percent}% of the total budget used`);
            $('.progress__bar', bar).style.width = `${Math.min(100, percent)}%`;
        }

        function budgetCard(budget) {
            const inputId  = `limit-${budget.category_id}`;
            const errorId  = `${inputId}-error`;
            const hasLimit = budget.monthly_limit !== null;

            const input = el('input', {
                type: 'number', id: inputId, name: 'monthly_limit', class: 'field__input',
                inputmode: 'decimal', step: '0.01', min: '0.01', max: '99999999.99', required: true,
                placeholder: 'e.g. 300', value: hasLimit ? budget.monthly_limit.toFixed(2) : null,
                'aria-describedby': errorId,
            });
            const error = el('p', { class: 'field__error', id: errorId, hidden: true });
            const saveButton = el('button', { type: 'submit', class: 'btn btn--primary btn--sm', text: hasLimit ? 'Update' : 'Set limit' });

            const form = el('form', { class: 'budget-form', novalidate: true },
                el('div', { class: 'field' },
                    el('label', { for: inputId, class: 'visually-hidden', text: `Monthly limit for ${budget.category_name}` }),
                    input, error),
                saveButton);

            form.addEventListener('submit', (event) => {
                event.preventDefault();
                saveLimit(budget, input, error, saveButton);
            });

            const numbers = hasLimit
                ? el('div', { class: 'budget-card__numbers' },
                    el('span', {}, el('strong', { text: formatMoney(budget.spent) }), ` of ${formatMoney(budget.monthly_limit)}`),
                    el('span', { text: budget.remaining >= 0 ? `${formatMoney(budget.remaining)} left` : `${formatMoney(-budget.remaining)} over` }))
                : el('div', { class: 'budget-card__numbers' },
                    el('span', {}, el('strong', { text: formatMoney(budget.spent) }), ' spent'),
                    el('span', { text: 'No limit set' }));

            const removeButton = hasLimit
                ? el('button', { type: 'button', class: 'link-btn', text: 'Remove limit', onClick: () => removeLimit(budget) })
                : null;

            return el('article', { class: 'card budget-card', 'aria-label': `${budget.category_name} budget` },
                el('div', { class: 'budget-card__head' },
                    el('h3', { class: 'budget-card__name' }, categoryChip(budget.category_name, budget.color)),
                    statusBadge(budget)),
                numbers,
                hasLimit ? progressBar(budget.percent, budget.status, `${budget.category_name} budget used`) : null,
                hasLimit ? el('p', { class: 'tx-list__meta', style: { margin: '0' }, text: `${budget.percent}% used` }) : null,
                form,
                removeButton);
        }

        async function saveLimit(budget, input, error, button) {
            error.hidden = true;
            input.removeAttribute('aria-invalid');

            const value = input.value.trim();
            if (!value || Number(value) <= 0 || !/^\d+(\.\d{1,2})?$/.test(value)) {
                error.textContent = 'Enter a limit greater than 0, with up to 2 decimals.';
                error.hidden = false;
                input.setAttribute('aria-invalid', 'true');
                input.focus();
                return;
            }

            const { month, year } = splitPeriod(period);
            setBusy(button, true);
            try {
                const result = await api('budgets', {
                    method: 'POST',
                    body: { category_id: budget.category_id, monthly_limit: value, month, year },
                });
                showToast(`${budget.category_name}: ${result.message}`);
                toastBudgetAlert(result.data);
                load();
            } catch (err) {
                error.textContent = err.fieldErrors?.monthly_limit || err.message;
                error.hidden = false;
                input.setAttribute('aria-invalid', 'true');
                setBusy(button, false);
            }
        }

        async function removeLimit(budget) {
            const confirmed = await confirmAction(
                'Remove this limit?',
                `The ${budget.category_name} limit for ${periodLabel(period)} will be removed. Your transactions are not affected.`,
                'Remove',
            );
            if (!confirmed) return;

            try {
                await api(`budgets?id=${encodeURIComponent(budget.budget_id)}`, { method: 'DELETE' });
                showToast(`${budget.category_name} limit removed.`);
                load();
            } catch (error) {
                showToast(error.message, 'error');
            }
        }

        async function load() {
            const thisRequest = ++requestId;
            const { month, year } = splitPeriod(period);
            setLoading(grid, true);

            try {
                const { data } = await api('budgets', { params: { month, year } });
                if (thisRequest !== requestId) return;
                renderSummary(data.totals);
                renderAlertBanner(alerts, data.alerts);
                grid.replaceChildren(...(data.budgets.length
                    ? data.budgets.map(budgetCard)
                    : [emptyState('No expense categories', 'Add an expense category to start setting budgets.')]));
            } catch (error) {
                if (thisRequest !== requestId) return;
                grid.replaceChildren(errorState(error.message, load));
            } finally {
                if (thisRequest === requestId) setLoading(grid, false);
            }
        }

        initMonthPicker((next) => { period = next; load(); });
    }

    /* =================================================================
     * 11. Login and register pages
     * ================================================================= */

    /** Shared helpers for the two account forms. */
    function authForm(form) {
        const formError = $('[data-form-error]', form);
        const submitButton = $('button[type="submit"]', form);

        const clear = () => {
            formError.hidden = true;
            $$('[data-error-for]', form).forEach((node) => { node.hidden = true; node.textContent = ''; });
            $$('[aria-invalid]', form).forEach((node) => node.removeAttribute('aria-invalid'));
        };

        const show = (message, fieldErrors = {}) => {
            if (message) {
                formError.textContent = message;
                formError.hidden = false;
            }
            Object.entries(fieldErrors).forEach(([field, text]) => {
                const target = $(`[data-error-for="${field}"]`, form);
                if (target) { target.textContent = text; target.hidden = false; }
                form.elements[field]?.setAttribute('aria-invalid', 'true');
            });
            ($('[aria-invalid="true"]', form) || form.elements[0])?.focus();
        };

        /** Run an async account action with a busy button; show its errors in the form. */
        const run = async (action, busyLabel) => {
            const idle = submitButton.textContent;
            submitButton.disabled = true;
            submitButton.setAttribute('aria-busy', 'true');
            submitButton.replaceChildren(el('span', { class: 'spinner', 'aria-hidden': 'true' }), ` ${busyLabel}`);
            try {
                await action();
                window.location.replace('dashboard.html');
            } catch (error) {
                if (error instanceof store.StoreError) show(error.message, error.fieldErrors);
                else show('Something went wrong. Please try again.');
                submitButton.disabled = false;
                submitButton.removeAttribute('aria-busy');
                submitButton.textContent = idle;
            }
        };

        return { clear, show, run };
    }

    function storageWarning(form) {
        if (store.storageAvailable()) return false;
        const box = $('[data-form-error]', form);
        box.textContent = 'This browser is blocking local storage (for example in some private windows), so BudgetWise cannot save anything. Allow site data and reload the page.';
        box.hidden = false;
        $$('button', form).forEach((button) => { button.disabled = true; });
        return true;
    }

    function initLogin() {
        const form = $('#login-form');
        const helpers = authForm(form);
        if (storageWarning(form)) return;

        const notice = $('[data-auth-notice]');
        const params = new URLSearchParams(window.location.search);
        if (params.has('logged_out')) {
            notice.textContent = 'You have been logged out.';
            notice.hidden = false;
        }

        form.addEventListener('submit', (event) => {
            event.preventDefault();
            helpers.clear();
            const email = form.elements.email.value.trim();
            const password = form.elements.password.value;
            const errors = {};
            if (!email) errors.email = 'Please enter your email address.';
            if (!password) errors.password = 'Please enter your password.';
            if (Object.keys(errors).length) {
                helpers.show('', errors);
                return;
            }
            helpers.run(() => store.login(email, password), 'Logging in…');
        });

        $('[data-start-demo]')?.addEventListener('click', () => {
            helpers.clear();
            helpers.run(() => store.startDemo(), 'Preparing demo…');
        });
    }

    function initRegister() {
        const form = $('#register-form');
        const helpers = authForm(form);
        if (storageWarning(form)) return;
        const { PASSWORD_MIN_LENGTH } = store.limits;

        form.addEventListener('submit', (event) => {
            event.preventDefault();
            helpers.clear();
            const values = {
                name: form.elements.name.value.trim(),
                email: form.elements.email.value.trim(),
                password: form.elements.password.value,
                confirm_password: form.elements.confirm_password.value,
            };

            // Quick checks first; store.register() validates everything again.
            const errors = {};
            if (!values.name) errors.name = 'Please enter your name.';
            if (!values.email) errors.email = 'Please enter your email address.';
            else if (!form.elements.email.checkValidity()) errors.email = 'Please enter a valid email address.';
            if (values.password.length < PASSWORD_MIN_LENGTH) errors.password = `Password must be at least ${PASSWORD_MIN_LENGTH} characters.`;
            if (!values.confirm_password) errors.confirm_password = 'Please confirm your password.';
            else if (values.confirm_password !== values.password) errors.confirm_password = 'Passwords do not match.';
            if (Object.keys(errors).length) {
                helpers.show('Please fix the highlighted fields below.', errors);
                return;
            }
            helpers.run(() => store.register(values), 'Creating account…');
        });
    }

    /* =================================================================
     * 12. Backup export / import
     *  The data lives in this browser only, so a JSON backup is the way
     *  to move it to another browser or keep a copy.
     * ================================================================= */

    function initBackup() {
        $$('[data-export]').forEach((button) => {
            button.addEventListener('click', () => {
                try {
                    const backup = store.exportBackup();
                    const blob = new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' });
                    const link = el('a', { href: URL.createObjectURL(blob), download: `budgetwise-backup-${todayIso()}.json` });
                    document.body.append(link);
                    link.click();
                    link.remove();
                    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
                    showToast(`Backup saved: ${backup.transactions.length} transactions, ${backup.budgets.length} budgets.`);
                } catch (error) {
                    showToast(error.message || 'The backup could not be created.', 'error');
                }
            });
        });

        const fileInput = $('#import-file');
        if (!fileInput) return;

        $$('[data-import]').forEach((button) => button.addEventListener('click', () => fileInput.click()));

        fileInput.addEventListener('change', async () => {
            const file = fileInput.files[0];
            fileInput.value = '';
            if (!file) return;

            let backup;
            try {
                if (file.size > 5 * 1024 * 1024) throw new Error('too big');
                backup = JSON.parse(await file.text());
            } catch (error) {
                showToast('That file could not be read as a BudgetWise backup.', 'error');
                return;
            }

            const confirmed = await confirmAction(
                'Replace your data with this backup?',
                `Your current categories, transactions and budgets will be replaced by the ones in “${file.name}”. This can’t be undone.`,
                'Import backup',
            );
            if (!confirmed) return;

            try {
                const counts = store.importBackup(backup);
                showToast(`Imported ${counts.transactions} transactions and ${counts.budgets} budgets.`);
                setTimeout(() => window.location.reload(), 900);
            } catch (error) {
                showToast(error.message, 'error');
            }
        });
    }

    /* =================================================================
     * 13. Start-up
     * ================================================================= */

    document.addEventListener('DOMContentLoaded', () => {
        initThemeToggle();
        initSidebar();
        initDialogCloseButtons();
        initAccount();
        initBackup();
        $$('[data-year]').forEach((node) => { node.textContent = String(new Date().getFullYear()); });

        const pages = {
            dashboard: initDashboard,
            transactions: initTransactions,
            budgets: initBudgets,
            login: initLogin,
            register: initRegister,
        };
        pages[document.body.dataset.page]?.();
    });
})();
