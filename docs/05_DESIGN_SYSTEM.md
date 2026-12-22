# Dynamic CRM — Color Scheme, UI Shell & Screen Specifications (v1.1)

| | |
| --- | --- |
| Status | Binding for every UI task |
| Version | 1.1 |
| Date | 2026-12-02 (Asia/Calcutta) |

This is the only visual language for the product. Cursor, Antigravity, and any other agent apply it on every task. A screen that needs a color not listed here stops and uses the nearest token. It does not add a new hue.

The theme is light. There is no dark theme. Do not add `dark:` variants, a theme toggle, or a second palette.

---

## 1. Tokens

Phase 2 puts this block in `packages/frontend/src/styles.css` unchanged and does not add other color variables.

```css
:root {
  --color-canvas: #f8fafc;
  --color-surface: #ffffff;
  --color-surface-muted: #f1f5f9;
  --color-ink: #0f172a;
  --color-ink-secondary: #1e293b;
  --color-ink-muted: #475569;
  --color-ink-subtle: #64748b;
  --color-border: #cbd5e1;
  --color-border-subtle: #e2e8f0;
  --color-primary: #0369a1;
  --color-primary-hover: #075985;
  --color-primary-soft: #f0f9ff;
  --color-on-primary: #ffffff;
  --color-success: #047857;
  --color-success-soft: #ecfdf5;
  --color-warning: #b45309;
  --color-warning-soft: #fffbeb;
  --color-danger: #b91c1c;
  --color-danger-soft: #fef2f2;
  --color-focus: #0369a1;
  --chart-1: #0369a1;
  --chart-2: #0f766e;
  --chart-3: #b45309;
  --chart-4: #334155;
  --chart-5: #be123c;
  --chart-6: #047857;
}
```

Tailwind utilities are the way components paint. Use only the classes in the tables below. They match the variables. Arbitrary values such as `bg-[#112233]` and `text-purple-600` are outside the scheme.

---

## 2. Allowed Tailwind Classes

### Surfaces, text, borders

| Role | Classes |
| --- | --- |
| App canvas | `bg-slate-50` |
| Card, nav, top bar | `bg-white` |
| Muted well | `bg-slate-100` |
| Primary text | `text-slate-900` |
| Secondary text | `text-slate-800` or `text-slate-700` |
| Muted text | `text-slate-600` |
| Subtle text, unknown status | `text-slate-500` |
| Default border | `border-slate-200` |
| Stronger border, inputs | `border-slate-300` |
| Divider | `divide-slate-200` |

### Primary action

| Role | Classes |
| --- | --- |
| Primary button | `bg-sky-700 text-white hover:bg-sky-800` |
| Primary soft wash | `bg-sky-50 text-sky-800` |
| Link | `text-sky-700 hover:text-sky-800` |
| Focus | `focus:border-sky-700 focus:outline-none focus:ring-2 focus:ring-sky-700/30` |

### Status

Color is never the only signal. Pair it with a word or an icon.

| State | Text | Wash |
| --- | --- | --- |
| Up, success, resolved, paid | `text-emerald-700` | `bg-emerald-50` |
| Degraded, warning, SLA risk, low stock, trial | `text-amber-700` | `bg-amber-50` |
| Down, critical, error, overdue, suspended | `text-red-700` | `bg-red-50` |
| Maintenance, unknown, paused, draft | `text-slate-600` | `bg-slate-100` |
| Info, active badge | `text-sky-700` | `bg-sky-50` |

Incident severity uses the same mapping: `info` → sky, `warning` → amber, `critical` → red.

### Buttons

| Kind | Classes |
| --- | --- |
| Primary | `inline-flex items-center rounded-md bg-sky-700 px-3 py-2 text-sm font-medium text-white hover:bg-sky-800 focus:outline-none focus:ring-2 focus:ring-sky-700/30` |
| Secondary | `inline-flex items-center rounded-md border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-800 hover:bg-slate-50` |
| Danger | `inline-flex items-center rounded-md border border-red-700 bg-white px-3 py-2 text-sm font-medium text-red-700 hover:bg-red-50` |
| Danger confirm | `inline-flex items-center rounded-md bg-red-700 px-3 py-2 text-sm font-medium text-white hover:bg-red-800` |

`bg-red-800` is allowed only on the danger-confirm hover. No other red background is allowed.

---

## 3. Chart Series

Chart.js and ECharts use these hex values, in this order, and no library default palette.

| Token | Hex | Use |
| --- | --- | --- |
| `--chart-1` | `#0369a1` | Primary series |
| `--chart-2` | `#0f766e` | Second series |
| `--chart-3` | `#b45309` | Third series |
| `--chart-4` | `#334155` | Fourth series |
| `--chart-5` | `#be123c` | Fifth series |
| `--chart-6` | `#047857` | Sixth series |

`#0f766e` and `#be123c` appear only inside charts. They are not button, badge, or link colors.
Grid lines are `#e2e8f0`. Axis labels are `#475569`. Tooltip surface is `#ffffff` with border `#cbd5e1` and text `#0f172a`.

---

## 4. Shape, Type & Shell

| Decision | Value |
| --- | --- |
| Font | Tailwind's default sans. No webfont, no `font-serif`. |
| Identifiers, money minor/formatted, SKUs, metric numbers | `font-mono text-sm` |
| Control radius | `rounded-md` |
| Card and dialog radius | `rounded-lg` |
| Pill radius | `rounded-full` only for a status dot or an avatar |
| Control shadow | `shadow-sm` |
| Card shadow | `shadow-sm` |
| Page title | `text-xl font-semibold text-slate-900` |
| Section title | `text-sm font-semibold text-slate-900` |
| Body | `text-sm text-slate-700` |

Signed-in shell:
- Canvas: `min-h-screen bg-slate-50 text-slate-900`
- Left navigation: `w-60 shrink-0 border-r border-slate-200 bg-white` (responsive slide-over on `<768px`)
- Top bar: `flex h-14 items-center border-b border-slate-200 bg-white px-4` (global search trigger, notification bell, user/role menu)
- Main: `flex-1 p-6`
- Active nav item: `bg-sky-50 text-sky-800`
- Inactive nav item: `text-slate-700 hover:bg-slate-50`
- Card: `rounded-lg border border-slate-200 bg-white p-4 shadow-sm`

Inputs follow [04_DYNAMIC_ENGINE.md](04_DYNAMIC_ENGINE.md): white surface, `border-slate-300`, sky focus ring, `text-sm`, `rounded-md`. Error text is `text-sm text-red-700`. Help text is `text-sm text-slate-600`.

---

## 5. v1.1 Screen Specifications

Every new screen uses the exact tokens, cards, buttons, and table classes above.

### 5.1 Role Editor (`/settings/roles/:id`)

- **Header:** Role name, system badge (`bg-slate-100 text-slate-600`), revision counter (`font-mono text-sm`), **Preview as this role** toggle (`bg-sky-50 text-sky-800` banner when active), Save button (`Primary`).
- **Tab 1 — Permission Matrix:** Table with sticky left column listing resources (`Customers`, `Contacts`, `Leads`, `Opportunities`, `Products`, `Quotes`, `Orders`, `Invoices`, `Inventory`, `Tickets`, `Nodes`, `Users & Roles`, `Workflows`, `Reports`, `Settings`) and action columns (`Read`, `Create`, `Update`, `Delete`, `Approve`, `Export`, `Manage`).
  - Each cell is a native `<select>` (`rounded-md border-slate-300 text-sm`) with valid scopes for that resource (`none`, `own`, `team`, `all`, `linked_customer`).
  - Dangerous actions (`Delete`, `Export`, `Users & Roles`, `Billing`, `Support Access`) display an explicit `amber-50 text-amber-700` warning tag (`Sensitive`) and optional `Require recent MFA` checkbox.
  - Multi-role union policy note displayed in a `bg-slate-100 text-slate-700` callout banner above the grid.
- **Tab 2 — Field Access:** Entity selector dropdown on top, followed by a table of all core + active custom fields for that entity with a 3-way segmented control (`Hidden`, `Read`, `Write`) using `bg-sky-50 text-sky-800` for active segment and `bg-white text-slate-700` for inactive segments.

### 5.2 View Builder & Generic Record List (`/records/:entity`)

- **Toolbar:** Saved View selector (`<select>`), **Filters** drawer toggle showing active filter chip count (`bg-sky-50 text-sky-800`), **Columns** popover (`CdkConnectedOverlay`), **Export CSV** (`Secondary`), **Import CSV** (`Secondary`), and **New {Entity}** (`Primary`, hidden via `*can` if lacking create permission).
- **Filter Builder Drawer:** Rows of `[Field select (capped to 20 filterable custom + core fields)] [Operator select] [Value input]` with `+ Add condition` and `Save as view` (personal or shared toggle).
- **Virtual Table:** Uses `@angular/cdk/scrolling` (`cdk-virtual-scroll-viewport`) for lists exceeding 100 rows. Header row `bg-slate-100 text-slate-700 text-xs font-semibold uppercase`; row hover `hover:bg-slate-50`; bulk-selection bar (`bg-sky-50 border-sky-700`) appears when `>= 1` row is checked.

### 5.3 Workflow Builder (`/settings/workflows/:id`)

- **Linear Card Pipeline (no arbitrary canvas/gradients):** Three stacked `rounded-lg border border-slate-200 bg-white p-4 shadow-sm` cards connected by `border-l-2 border-slate-300` vertical connectors:
  1. **Trigger Card:** Entity select + Event (`record.created`, `record.updated`, `status.changed`, `schedule`).
  2. **Conditions Card:** `ALL (AND)` / `ANY (OR)` rule rows mirroring the View Builder filter row.
  3. **Actions List:** Ordered `CdkDropList` of action cards (`set_field`, `assign_user`, `create_task`, `send_email`, `call_webhook`, `request_approval`), each expandable inline.
- **Run History Tab:** Paginated execution log table showing status badges (`emerald` succeeded, `amber` retrying, `red` failed/loop-halted), `font-mono` run ID, and error summary.

### 5.4 Report Builder (`/reports/:id`)

- **Split Configuration & Preview Layout:** Left config rail (`w-80 shrink-0` on `lg`, stacked above on mobile) with Entity, Columns/Dimensions, Aggregate Metric (`count`, `sum`, `avg`, `min`, `max`), Filter rows, Chart Type (`table`, `bar`, `line`), and Schedule modal trigger.
- **Main Preview Card:** Renders Chart.js / ECharts using the Section 3 palette + a `cdk-virtual-scroll-viewport` summary table underneath (and visually hidden accessible data table). Shows row-cap notice (`bg-slate-100 text-slate-600`) when truncated.

### 5.5 Onboarding Checklist (Top-of-Dashboard Card)

- Dismissible `rounded-lg border border-slate-200 bg-white p-4 shadow-sm` card showing template name, horizontal progress bar (`bg-slate-100` track with `bg-sky-700` fill — no gradient), and checklist rows with `emerald-700` check icon + action link (`text-sky-700`) for each pending step (Company & GST details, Invite team, Review roles/fields, Create first record).

### 5.6 Billing, Plan & Support Access Screens (`/settings/billing`, `/settings/support`)

- **Current Plan Card:** Plan name, trial countdown or billing cycle badge (`bg-amber-50 text-amber-700` when trial `<= 3 days` or past-due; `bg-emerald-50 text-emerald-700` when active), seat/record/storage usage meters (`bg-slate-100` track, `bg-sky-700` normal fill, `bg-amber-50`/`text-amber-700` `>= 80%`, `bg-red-50`/`text-red-700` at `100%`).
- **Module Toggles Table:** Lists `crm`, `orders_billing`, `inventory`, `service_desk`, `monitoring`, `automation_reporting` with plan eligibility and active status word.
- **Invoices Table:** Date, invoice number (`font-mono`), amount (`font-mono`), status word, PDF download link.
- **Support Access Card (Owner only):** Time-limited grant duration picker (`1h`, `4h`, `24h`), reason input, active grant countdown with immediate **Revoke** (`Danger`) button.

---

## 6. What Agents Must Not Add

- A new brand color, gradient, glass effect, or illustration style.
- Purple, indigo, pink, orange, lime, teal (outside charts), rose (outside charts), or fuchsia utilities.
- A dark theme or `dark:` utility classes.
- A component library (Material, PrimeNG, Bootstrap, daisyUI, shadcn). Styling is Tailwind utilities from this document plus Angular CDK for behavior.
- A second button style or a one-off hex in a component template.
- A status indicator without an accompanying status word or accessible text.
