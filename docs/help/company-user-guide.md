# How your company can use Dynamic CRM

This guide is for people who will actually log in and work. It is written for a company with four teams:

- Operations
- Retail sales
- HR
- Admin / IT

You do not need to be technical to use it. If a screen is missing from your menu, your role simply does not include that work.

---

## 1. What this CRM is, in plain words

Dynamic CRM is one shared office for your company.

Instead of keeping customer names in Excel, stock in another sheet, complaints in WhatsApp, and laptop issues in email, everyone works in one place. Each person sees only the work they are allowed to see.

Think of it like a building:

- The **company workspace** is the building. Your data stays inside your company.
- Each **person** has a key card (login).
- Each **role** decides which rooms that person can enter.
- Each **team** uses the rooms that match their job.

**Small example**

Priya in retail sales opens Customers and creates “Mehta Super Store”.  
Ravi in operations opens Inventory and checks how many units of “LED Bulb 9W” are left.  
Neha in HR opens Service Desk and logs “New joiner laptop not ready”.  
Amit in IT opens Monitoring and sees that the billing PC in the Pune store is offline.

Same login screen. Different jobs.

---

## 2. What this CRM is not

This product is a business operations CRM. It is **not**:

- Payroll software
- Attendance or leave software
- A full HRMS
- A WhatsApp or SMS tool
- A card-payment gateway for your shop customers

**Small example**

HR can track “Onboarding request for Ananya” as a ticket or a custom record.  
HR cannot run salary, PF, or attendance from this CRM.

If your company needs those HR jobs, keep them in your HR tool. Use this CRM for customers, sales, stock, internal requests, and IT work.

---

## 3. How to start using it in your company

### Step 1. Create the company workspace

One person, usually the business owner or IT admin, creates the workspace.

On the login page, choose **Create a workspace**. Fill:

- Company name
- A short workspace name, such as `bright-retail`
- Your name, email, and password
- A starting template

Which template to pick:

| Your company looks like | Pick this template |
| --- | --- |
| Shops, products, stock, purchase and sale | Distribution inventory |
| Internal requests, tickets, operations follow-up | Ops helpdesk |
| IT services, servers, customer support | IT services |

**Small example**

A retail company with 4 stores and a warehouse should pick **Distribution inventory**. That starting setup is closer to products, stock, and orders.

The first person who signs up becomes the **Owner**.

### Step 2. Sign in

Open the app, enter email and password, and complete the authenticator code if your company requires it.

For the local demo already on this machine:

- URL: `http://localhost:4200`
- Email: `admin@demo.local`
- Password: `DemoPassword!123`

**Small example**

On Monday morning, Meera from sales opens the app, signs in, and lands on the Dashboard. She does not need a VPN or a shared Excel file.

### Step 3. Finish the first-day checklist

The Dashboard shows four setup steps:

1. Company and GST details
2. Invite team
3. Review roles and fields
4. Create the first customer record

**Small example**

The Owner adds GSTIN and state for “Bright Retail Pvt Ltd”, invites Priya (sales), Ravi (operations), Neha (HR), and Amit (IT), then creates the first customer: “Mehta Super Store”.

### Step 4. Give each person the right role

Do not give everyone Owner access. Give people only the work they do.

Suggested roles for your company:

| Person | Suggested role | What they should see |
| --- | --- | --- |
| Business owner | Owner | Everything, including billing and support access |
| IT / system admin | Admin | Users, roles, fields, workflows, monitoring |
| Retail sales | Sales | Customers, leads, quotes, orders, invoices |
| Operations / warehouse | Operations | Products, stock, purchase receipts, transfers |
| HR | HR desk | Internal tickets and HR custom records |
| Store customer or dealer | Customer login | Only their own company’s records |

**Small example**

Priya can create a quote for Mehta Super Store.  
She cannot change warehouse stock.  
Ravi can receive 200 bulbs into the warehouse.  
He cannot see the company’s SaaS billing page.

---

## 4. The screen, room by room

After login you see:

- Left menu: the rooms you are allowed to enter
- Top bar: your name, Notifications, Sign out
- Main area: the page you opened

If a menu item is missing, that is normal. Sales may not see Roles. HR may not see Inventory.

### Overview (Dashboard)

This is the home page. It shows the onboarding checklist and a few counts, such as customers and tickets.

**Small example**

The Owner opens Overview in the morning and sees 42 customers, 6 open tickets, and 1 open incident. That is enough to know where the day is busy.

### Customers

This is the address book of companies you sell to or serve.

You can add a customer, keep contacts, and store extra details your admin added, such as “Store city” or “Dealer type”.

**Small example**

Priya adds:

- Customer: Mehta Super Store
- Contact: Anil Mehta, `anil@mehtastore.example`
- City: Nashik
- Type: Retail dealer

Later, anyone in sales can find this store without asking Priya on WhatsApp.

### Orders & Catalog

This is where products, quotes, orders, and invoices live.

A product has a SKU, name, GST rate, and price. GST is stored in basis points. `1800` means 18%.

**Small example**

Admin adds product:

- SKU: `LED-9W`
- Name: LED Bulb 9W
- GST: 18%
- Price: stored in minor units, so ₹100.00 is entered as `10000`

Priya then quotes 50 bulbs to Mehta Super Store. After they agree, the quote becomes an order, then an invoice. When the store pays by UPI or bank transfer, accounts records that payment in the CRM. The CRM does **not** charge the customer’s card by itself.

### Inventory

This is the stock room.

You can see:

- **On hand**: physically present
- **Reserved**: already promised to an order
- **Available**: still free to sell

**Small example**

Warehouse has 80 bulbs on hand. Sales already reserved 50 for Mehta Super Store. Available is 30. If another store asks for 40, operations knows there are not enough free units.

Operations can also receive goods from a supplier, move stock between warehouse and store, adjust a damaged quantity, and count stock.

### Service Desk

This is the request desk. A ticket is one piece of work with a title, priority, and status.

Use it for:

- Customer complaints
- Store issues
- HR requests
- IT issues

**Small example**

A store manager says the billing printer is jammed. Amit creates ticket “Pune store printer jam”, priority High. The ticket stays open until IT fixes it. If the promised response time is missed, the ticket shows **SLA Breached**.

### Monitoring

This is for IT. It watches computers, servers, or other nodes.

A node can send a heartbeat. If the heartbeat stops, the node is treated as down. IT can also keep alert rules, such as “CPU above 90%”.

**Small example**

The billing PC in the Nashik store stops sending heartbeats. Amit sees the node as down and opens a ticket before the store calls in a panic.

If your company does not turn Monitoring on, this menu stays hidden.

### Reports

This is for questions like “How many customers are active?” or “How many tickets are still open?”

You pick what to count, group, and preview as a table or chart. A report can also be scheduled.

**Small example**

The Owner asks, “How many tickets did we close this week?”  
IT opens Reports, runs a ticket report grouped by status, and shares the number in the Monday meeting.

### Workflows

A workflow is an automatic helper.

You set:

1. When it should start, such as “a record was created”
2. Which condition must be true
3. What it should do, such as notify someone or ask for approval

**Small example**

When a new customer is created, a workflow can notify the sales manager: “New dealer added: Mehta Super Store”. Nobody has to remember to send that message by hand.

### Records

This is the flexible list for extra record types your company invents.

Built-in pages cover customers, orders, stock, and tickets. Records is for anything else.

**Small example**

HR asks admin to create a custom record type called **Onboarding**. Each new joiner becomes one record:

- Name: Ananya Shah
- Joining date: 5 Jan
- Laptop needed: Yes
- ID card: Pending

HR can filter “Laptop needed = Yes” without keeping a side spreadsheet.

### Lifecycles

A lifecycle is the list of allowed statuses, and which status can move to which next status.

**Small example**

A ticket may move:

`Open` → `In progress` → `Waiting on store` → `Closed`

It should not jump from `Closed` back to `Open` unless your admin allows that path.

### Roles & Permissions

This is where admin decides who can do what.

Two ideas matter:

- **Permission**: can this person read, create, update, or delete?
- **Scope**: whose records can they see? Only their own, their team’s, everyone’s, or only one customer’s?

**Small example**

Priya’s sales role can read **all** customers, because sales shares the dealer list.  
A junior salesperson can be limited to **own** customers, so they only see dealers assigned to them.

Only people with **Manage roles** can create roles. Usually that is Owner or Admin.

### Plan & Billing

This is **your company’s subscription to Dynamic CRM**, not the invoices you send to Mehta Super Store.

Owner can see the plan, trial, and module list.

**Small example**

The 14-day trial is ending. Owner opens Plan & Billing, checks the plan, and upgrades so the team is not locked out.

### Support

Only the Owner should use this.

If the company that runs Dynamic CRM needs to look at your data to fix a problem, Owner can grant short support access: 1 hour, 4 hours, or 24 hours. Owner can revoke it immediately.

**Small example**

Login is failing for three users. Owner grants 4-hour support access, support checks the issue, and Owner revokes access the same afternoon.

### Notifications

The bell in the top bar shows in-app messages, such as a new assignment or an alert.

**Small example**

Ravi gets a notification: “Low stock: LED Bulb 9W in Main Warehouse”. He does not have to keep refreshing the Inventory page.

### Sign out

Always sign out on a shared store PC.

**Small example**

The Pune store counter PC is used by two people. After billing work, the user clicks Sign out so the next person does not see the previous session.

---

## 5. How each of your teams uses it

### Retail sales team

Sales uses the CRM to move a stranger into a paying customer.

Typical path:

1. Capture a lead
2. Convert the lead into a customer
3. Create a quote
4. Convert the quote into an order
5. Raise an invoice
6. Record the payment when money arrives

**Small example: one dealer order**

1. A shop owner fills the website form. A lead named “Kiran Electricals” appears.
2. Priya calls Kiran, confirms interest, and converts the lead into a customer.
3. Priya quotes 20 ceiling fans.
4. Kiran agrees. The quote becomes an order.
5. Accounts issues the GST invoice.
6. Kiran pays by bank transfer. Accounts records the payment against the invoice.

Sales should not edit warehouse counts. If stock is short, sales asks operations.

### Operations team

Operations keeps goods moving and stock honest.

Typical work:

- Check available stock before promising a delivery
- Receive a purchase from a supplier
- Transfer stock from warehouse to a store
- Count stock and correct mismatches
- Watch low-stock alerts

**Small example: store refill**

Nashik store has 4 fans left. Ravi checks Inventory, sees 40 available in the main warehouse, transfers 12 fans to Nashik, and the store can sell again the next morning.

If a carton arrives damaged, Ravi records an adjustment with a reason. The stock history stays, so nobody can quietly rewrite yesterday’s numbers.

### HR team

HR uses the CRM as an internal request desk, not as payroll.

Good HR uses:

- Tickets for employee requests
- Custom records for onboarding or exit checklists
- Roles so salary or personal fields stay hidden from other teams

**Small example: new joiner**

Neha creates ticket “Onboard Ananya Shah, joining 5 Jan”.  
She adds a custom onboarding record with laptop, email ID, and ID card.  
IT sees the laptop task. Admin sees the email-ID task. HR sees the full checklist.  
Sales does not see Ananya’s personal documents.

HR should not put Aadhaar, bank account, or salary into a field that every employee can read. Ask admin to hide those fields.

### Admin / IT team

IT keeps the workspace usable and the machines healthy.

Typical work:

- Invite users and disable leavers
- Create roles
- Add custom fields
- Set ticket statuses
- Watch Monitoring
- Handle internal IT tickets
- Grant support access only when Owner approves

**Small example: employee leaves**

Rohit from sales resigns. Amit disables Rohit’s login the same day. Rohit can no longer open customers or quotes. The customer records stay with the company.

---

## 6. One full company story, from start to finish

This is the easiest way to see how the four teams share one CRM.

**Monday**

- Owner invites the four teams and sets roles.
- Admin adds product `FAN-CEIL-01`, GST 18%.
- Operations receives 40 fans into Main Warehouse.

**Tuesday**

- Sales converts lead “Kiran Electricals” into a customer.
- Sales quotes 10 fans.
- Operations checks Inventory: 40 available, so the quote is safe.

**Wednesday**

- Customer agrees. Quote becomes an order. 10 fans are reserved.
- Available stock becomes 30.
- Accounts issues the invoice.

**Thursday**

- Operations ships 10 fans. On-hand stock falls.
- Customer pays. Payment is recorded.
- Store later reports a dead-on-arrival fan. Service Desk opens a ticket.

**Friday**

- IT replaces the fan and closes the ticket.
- Owner opens Reports and sees open tickets and customer count.
- HR uses the same Service Desk for “Need visiting cards for new sales hire”.

Nobody copied data from one team’s Excel file into another team’s Excel file.

---

## 7. Everyday actions, with small examples

### Add a customer

Go to **Customers** → **New customer** → enter name and currency → Save.

**Example:** Add “Mehta Super Store”, currency `INR`.

### Add a product

Go to **Orders & Catalog** → **New Product** → enter SKU, name, GST, and price → Save.

**Example:** SKU `LED-9W`, GST `1800` for 18%, price `10000` for ₹100.00.

### Check stock

Go to **Inventory**. Read On hand, Reserved, and Available.

**Example:** On hand 80, Reserved 50, Available 30. You can promise only 30 more.

### Raise an internal request

Go to **Service Desk** and create a ticket.

**Example:** “Need new mouse for accounts PC”, priority Normal.

### Find work quickly

Use lists, filters, and saved views on Records. Search is there so you do not scroll forever.

**Example:** Save a view called “Nashik dealers” so Priya can open only Nashik customers every morning.

### Import old Excel data

Use CSV import. Do a dry run first. The dry run shows errors before anything is saved.

**Example:** You import 200 old dealers. Row 18 fails because email is missing. You fix that row and import again.

### Export a list

Export CSV from the list you are allowed to see. Hidden fields stay hidden in the file too.

**Example:** Sales exports customer names. A field marked hidden, such as internal credit notes, does not appear in the CSV.

### Attach a file

You can attach allowed files such as PDF, PNG, JPEG, CSV, or XLSX, up to 25 MiB.

**Example:** Attach the signed dealer agreement PDF to Mehta Super Store.

### Reset a forgotten password

On the login page, use **Forgot password?**. The system does not tell a stranger whether that email exists.

**Example:** Priya forgets her password, requests a reset, and sets a new one from the email link.

---

## 8. Who can create roles?

Only a user whose role includes **Manage roles**.

Usually:

- Owner: yes
- Admin: yes
- Sales, operations, HR, customer login: no

**Small example**

Neha in HR asks for a new role called “HR desk”. She cannot create it herself. Amit in IT creates it, gives ticket access, and hides inventory and billing.

A person also cannot create a role more powerful than their own role.

---

## 9. What each team should do in week 1

### Owner

- Create the workspace
- Add company and GST details
- Invite the four teams
- Keep at least one Owner always active

### Admin / IT

- Create roles for Sales, Operations, HR, and IT
- Add the custom fields your teams actually need
- Turn on only the modules you will use
- Add monitored store PCs if IT wants Monitoring

### Retail sales

- Import or create current dealers
- Add contacts
- Start using quotes instead of WhatsApp price lists

### Operations

- Create warehouse and store locations
- Enter opening stock
- Agree with sales: nobody promises delivery without checking Available

### HR

- List the internal requests you currently handle on email
- Ask admin for an HR ticket category or an Onboarding custom record
- Confirm which personal fields must stay hidden

---

## 10. Simple rules that keep the CRM clean

1. One customer, one record. Do not create “Mehta Store” and “Mehta Super Store” as two dealers unless they really are two companies.
2. Put the latest status on the record, not only in chat.
3. Do not share passwords. Invite the person.
4. Disable leavers the same day.
5. Do not store salary, Aadhaar, or bank details in a field everyone can read.
6. Check Available stock before promising a delivery date.
7. Record payments in the CRM when money arrives, so invoice balance stays true.
8. Sign out on shared store computers.

**Small example**

If sales writes “Kiran will pay Friday” only in WhatsApp, accounts cannot see it. If sales records the invoice and later the payment, accounts and the Owner can both see the truth.

---

## 11. Common questions

**I cannot see Inventory. Is the app broken?**  
Usually no. Your role does not include inventory. Ask admin if you really need it.

**Why does GST show 18% when I typed 1800?**  
The product form asks for basis points. 1800 basis points = 18%.

**Can two companies see each other’s data?**  
No. Each workspace is separate.

**Can a dealer log in?**  
Yes, if you create a linked customer user. That person sees only their own company’s records.

**Can I use this on a phone?**  
You can open it in a mobile browser. There is no separate Android or iPhone app in this version.

**Does Monitoring work if we only have shops and no servers?**  
You can leave Monitoring off. Retail and operations can still use customers, orders, stock, and tickets.

**Can HR run leave balances here?**  
Not as a built-in HR module. HR can track requests and checklists. Leave balances belong in an HR tool.

**Who pays for Dynamic CRM itself?**  
The Owner, from Plan & Billing. That is separate from the GST invoices you raise to your dealers.

---

## 12. Short map of the left menu

| Menu | Who uses it most | One-line meaning |
| --- | --- | --- |
| Overview | Everyone | Home page and setup checklist |
| Customers | Sales | Dealer and customer list |
| Orders & Catalog | Sales, accounts | Products, quotes, orders, invoices |
| Inventory | Operations | Stock in warehouse and store |
| Service Desk | HR, IT, support | Tickets and request tracking |
| Monitoring | IT | Machine health and alerts |
| Reports | Owner, managers | Counts, charts, scheduled reports |
| Workflows | Admin | Automatic follow-up rules |
| Records | Admin, HR, ops | Extra record types you invent |
| Lifecycles | Admin | Allowed statuses |
| Roles & Permissions | Owner, Admin | Who can see and do what |
| Plan & Billing | Owner | Your Dynamic CRM subscription |
| Support | Owner | Temporary help from platform support |

---

## 13. If you remember only five things

1. This CRM is one shared office for sales, operations, HR requests, and IT.
2. Each person logs in and sees only their job.
3. Sales wins the customer. Operations keeps stock true. HR and IT track requests. Owner watches the whole picture.
4. Write the work on the record, not only in chat.
5. Start small: customers, products, stock, and tickets. Add custom fields only when a team really needs them.
