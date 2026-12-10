# BudgetWise (static edition)

**Plan smarter. Spend wiser.**

BudgetWise is a budget planner for tracking income and expenses, setting monthly limits per category, and seeing at a glance where your money goes. This edition is built with **HTML5, CSS3 and vanilla JavaScript (ES6+) only**. It has no PHP, no MySQL and no build step, and it needs no server: open `index.html` in a browser and it works.

Your data is saved in the browser's `localStorage`, on your own device.

---

## Quick start

1. Unzip `budgetwise-static.zip` anywhere (for example on your Desktop).
2. Double-click `index.html`. It opens in your default browser.
3. Choose **Create an account**, or **Explore with sample data** to try a ready-made demo account with three months of transactions and budgets.

That's it. Nothing to install, no XAMPP, no database import.

> **Optional:** if you'd rather serve it over `http://`, any static server works, for example `npx serve .` or `python -m http.server` inside the folder, or drop the folder onto GitHub Pages, Netlify or similar.

---

## Features

**Accounts**
- Register with name, unique email, password (minimum 8 characters) and password confirmation, all validated.
- Log in and log out. Each login starts a fresh session with a new random session id.
- Passwords are never stored. They are salted and hashed with PBKDF2-SHA-256 (210,000 iterations) through the browser's Web Crypto API, and checked with a constant-time comparison.
- Pages that need an account redirect to the login page, and every data request checks the logged-in user and only returns that user's data.
- The default categories (Salary, Freelance, Rent, Food, Transport, Entertainment, Bills, Shopping, Health) are copied to each new account.

**Income and expense tracking**
- Add, edit and delete transactions (amount, type, category, date, note) in a dialog, without page reloads.
- Transactions table with search, filters (type, category, date range), sortable columns, pagination (10/25/50 per page) and filtered totals.

**Category budgets with alerts**
- A monthly limit per expense category, with a month selector to view and set past or future months.
- Progress bars: green under 70%, amber from 70% to 99%, red at 100% or more.
- Alert banner and toasts when a category reaches 80% and when it reaches or goes over its limit.

**Dashboard**
- Total income, total expenses, balance and savings rate for the selected month.
- Recent transactions, a "Budgets at risk" panel and a "Where your money went" breakdown.
- Month selector that updates everything, and remembers the month as you move between pages.

**Currency**
- Pick **US dollar** or **Pakistani rupee (PKR)** under "Your data" in the sidebar. Amounts are then shown as `$1,250.00` or `Rs 1,250.00`. The choice is saved on your account and included in backups. It changes how amounts are shown, not the amounts themselves (no conversion).

**Your data**
- **Export backup** downloads a JSON file with your categories, transactions and budgets.
- **Import backup** replaces your data with a backup file (every row is validated first, and nothing changes if any of it is invalid). Use this to move to another browser or computer.
- **Delete account** removes the account and all its data from this browser.

**Design**
- Sidebar navigation that becomes a drawer on mobile, plus a top bar with your name and the theme toggle.
- Light and dark themes with CSS variables. The choice is saved in `localStorage` and defaults to the system preference.
- Spruce green and marigold palette, Sora and DM Sans from Google Fonts (falls back to system fonts offline).
- Responsive from phone to desktop, keyboard and screen-reader friendly (labels, focus rings, `aria-*` attributes, live regions), and respects reduced-motion settings.
- Empty, loading and error states throughout.

---

## Project structure

```
budgetwise-static/
├── index.html            Entry point: goes to the dashboard or the login page
├── login.html            Log in, or explore with sample data
├── register.html         Create an account
├── dashboard.html        Monthly summary, recent transactions, budgets at risk
├── transactions.html     Searchable, filterable, sortable, paged table
├── budgets.html          Monthly limits per expense category
├── assets/
│   ├── css/style.css     All styles (design tokens, light/dark themes, layout)
│   └── js/
│       ├── store.js      Data layer: storage, accounts, validation, "API"
│       └── app.js        Page behaviour: rendering, forms, dialogs, toasts
└── README.md
```

### How it replaces the PHP version

The PHP edition had JSON endpoints in `/api` (`transactions.php`, `budgets.php`, `categories.php`, `summary.php`). In this edition, `store.js` answers the same requests in the browser, with the same response shapes, the same server-side style validation rules and the same status codes (401, 404, 409, 422 and so on). `app.js` calls `store.request('transactions', …)` where it used to call `fetch('api/transactions.php')`, so the page logic is unchanged.

| PHP + MySQL edition            | Static edition                                         |
|--------------------------------|--------------------------------------------------------|
| MySQL tables                   | One JSON database in `localStorage` (`budgetwise:db`)  |
| `password_hash()` / `verify()` | PBKDF2-SHA-256 with a random salt (Web Crypto)         |
| PHP session                    | Session record in `localStorage` (`budgetwise:session`)|
| PDO prepared statements        | No SQL at all; every input is validated in `store.js`  |
| `htmlspecialchars()`           | User text is always written with `textContent`         |
| CSRF tokens                    | Not needed: there is no server to forge requests to    |

Money is stored as whole cents, so totals never pick up floating-point rounding errors.

---

## Things to know

- **Data stays in one browser.** Another browser, another computer or a private window starts empty. Use **Export backup** and **Import backup** to move data.
- **Clearing site data deletes it.** Clearing your browser's cookies and site data for this page removes your BudgetWise data too, so export a backup now and then.
- **Accounts are local.** Several people can have separate accounts in the same browser, and each only sees their own data through the app. However, anyone with access to the browser profile could read the stored data with developer tools, so this is not a substitute for a real server when the data must be private from other users of the same computer.
- **Opened from a file?** Chrome, Edge and Firefox all keep `localStorage` for pages opened from disk. Safari may not keep it between sessions for `file://` pages; if your data disappears in Safari, use a local static server (see Quick start) or another browser.
- Storage limit is about 5 MB per site, which is tens of thousands of transactions.

---

## Possible future improvements

1. Charts for monthly trends (income vs. expenses over the last 12 months).
2. Recurring transactions (rent, salary, subscriptions) that add themselves each month.
3. Custom category management page (the data layer already supports create, rename, recolour and delete).
4. CSV import from bank statements and CSV export for spreadsheets.
5. Optional cloud sync (for example through a small serverless function) so data follows you across devices.
6. IndexedDB storage with encryption at rest, using a key derived from the password.
7. Make it an installable PWA with a service worker, so it works fully offline including fonts.
8. More currencies, and conversion between them.
9. Savings goals with progress tracking.
