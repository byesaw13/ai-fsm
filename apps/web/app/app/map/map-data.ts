/** Owner system map. Update a node's "there" text in the same change that changes that step. */

import workItems from "./work-items.json";

export type MapRecord = { name: string; holds: string };

export type WorkStatus = "asked" | "idea" | "progress" | "backlog" | "deferred";

export type WorkItem = {
  id: string;
  title: string;
  branch: string;
  status: WorkStatus;
  phase: string;
  fit: string;
};

export type MapNode = {
  id: string;
  label: string;
  kind: "branch" | "lens" | "floor";
  step: number | null;
  intended: string;
  built: string;
  records: MapRecord[];
  screenHref: string;
  screenLabel: string;
};

export const WORK: WorkItem[] = workItems as WorkItem[];

export const BRANCHES: MapNode[] = [
  {
    id: "request",
    label: "Request",
    kind: "branch",
    step: 1,
    intended: "The message a homeowner or agent sends before anything is scheduled.",
    built: "The public form, the customer portal, a lead you or Claude log, and a text that clearly asks for work all store the request and file the customer (and the property when there is an address). None of them makes a job: booking the site visit, approving an estimate or pressing Create Job makes it. A text that only asks a question, or that the app is unsure about, makes no request. There is no place to attach photos.",
    records: [{ name: "booking_requests", holds: "Category, description, contact, address, and whether they agreed to texts." }],
    screenHref: "/app/requests",
    screenLabel: "Open Requests",
  },
  {
    id: "person",
    label: "Customer",
    kind: "branch",
    step: 2,
    intended: "Who we talk to, how they want to be reached, and who can open the customer page.",
    built: "Accepting a request creates the customer. The screen says Customers. The customer can later change phone and email from a link, with no password. With the Dovetails Phone app on the business phone, calls and texts with a customer's number land on their page, and a missed call stays in Call back until you call or text them. A text about a job or request that is already open goes on it; a text that clearly asks for new work makes a request (never a job), and a text the app is unsure about makes nothing — from an unknown number it does not even make a customer. A text the phone sends again (for example after the app moves to a new phone) is logged once.",
    records: [
      { name: "clients", holds: "Name, phone, email, preferred contact, and text consent." },
      { name: "communications_log", holds: "Every text and call with the customer: when, which way, and how it ended." },
    ],
    screenHref: "/app/clients",
    screenLabel: "Open Customers",
  },
  {
    id: "house",
    label: "Property",
    kind: "branch",
    step: 3,
    intended: "The home the work belongs to. Visits, photos, estimates, and invoices attach here.",
    built: "Accepting a request creates the property with the customer. The screen says Properties. The address is the record that lasts.",
    records: [
      { name: "properties", holds: "The address and which customer we serve there." },
    ],
    screenHref: "/app/properties",
    screenLabel: "Open Properties",
  },
  {
    id: "quote",
    label: "Estimate",
    kind: "branch",
    step: 4,
    intended: "A clear price for the agreed work, approved by the customer before the job starts.",
    built: "Prepare Estimate on the assessment turns the walkthrough into a draft: work by room, measured quantities, starting hours and questions. Rooms can list only the walls being painted, areas left unpainted and a vaulted peak; wall painting hours come from your pace (Settings → Labor & Pricing, where you edit each rate, mark it calibrated and set the hours in a work day), times a height factor for walls over 9 ft (Craftsman: ×1.23 to ×1.92), and paint from the area. Ceilings, trim and drywall patching each use their own method (rate or price book), and each task says which and what is missing. It opens as one row per room with labor, materials and what still needs you; open a room to adjust its tasks, or answer its questions and type a note, and Revise shows what would change and why before you keep it. Itemize materials lists what each room needs, priced from your saved materials first, and Apply sends that list to the job's buy list. When the same paint is listed in several rooms you can buy it together: the buy list shows 5-gallon pails and gallons, and each room carries its share. You choose T&M or a fixed price, see the modeled profit, then Apply to estimate. A prepared estimate starts with your standard deposit (Settings → Company, 30% by default), due before scheduling, and the customer page, PDF and print copy call it \"Deposit to book (30%)\". The customer page also shows your estimate terms from Settings, the same text as the PDF. On a room-by-room painting estimate, labor is priced per room and surface by the estimate rules, and paint and primer are the gallons the rooms need (none when the customer supplies paint); the shopping list uses the same gallons and there is no \"Pricing reconciliation\" line. Saving from a page opened before the estimate changed asks you to reload. It does not mix the old hours, materials, or answers into the estimate. The customer opens a link, types their name, and signs. That accepts the estimate; on a Good/Better/Best estimate they must pick an option, and the deposit follows that option. The job does not follow the pick yet. The final invoice copies the chosen option, and its lines add up to its subtotal. Extra work can be drafted in the office. The customer has no link to approve the added price. A suggested price-book line uses the book's price, or says Price needed. A materials line keeps what it cost you apart from the price the customer pays. When that price is higher, the line says how much it was marked up, and handling is not added on top of it. Each labor line keeps its person-hours, or says Hours missing. A flat estimate keeps one range on the estimate. The customer page, PDF and print copy show labor as one amount per room, with no hours or hourly rate. Options you name, price and explain on the prepared scope show in their own \"Optional add-ons\" box, apart from the total. When approving, the customer can tick priced add-ons: the deposit follows them, the estimate shows what was added, and the final invoice adds a line for each. A rental or equipment-use charge is its own line. It is not part of the materials total, and handling is not added on top of it. You and admins see an hourly baseline on each estimate: the person-hours, what the work comes to at your hourly rate (low, middle and high), how far your price is from the middle, and the labor rate left after costs against your cost floor. It never changes your price. A draft lists what it needs before it can be sent: person-hours on every labor line (or one range on a flat price), what each materials or equipment line costs you, and other direct costs confirmed ($0 is fine). Each item links to its field. A price below your cost floor sends only after you confirm it. Sending freezes the baseline, so a later rate change does not alter it. Good/Better/Best estimates have no baseline yet.",
    records: [
      { name: "estimates", holds: "The estimate, its status, and its total." },
      { name: "estimate_line_items", holds: "Each priced line, what a materials or equipment line cost, and the person-hours on a labor line." },
      { name: "change_orders", holds: "Added scope after approval. Approved-by is a staff user." },
    ],
    screenHref: "/app/estimates",
    screenLabel: "Open Estimates",
  },
  {
    id: "job",
    label: "Job",
    kind: "branch",
    step: 5,
    intended: "The accepted commitment. The estimate, the visits, and the invoice hang off this one job.",
    built: "Approving the estimate creates the job and a \"Schedule this job\" item, and sends the deposit request with its pay link (Settings can turn that off). The item waits on the deposit when the estimate says so, and turns ready to book once the deposit is paid. A work order sits under it for planning. You open the job, then its visits. A job made without a property gets the customer's property when they have just one; with several or none it stays open until you pick.",
    records: [
      { name: "jobs", holds: "Title, property, customer, and where it stands from quoted through invoiced." },
      { name: "work_orders", holds: "The internal plan. Not a screen of its own." },
    ],
    screenHref: "/app/jobs",
    screenLabel: "Open Jobs",
  },
  {
    id: "visit",
    label: "Visit",
    kind: "branch",
    step: 6,
    intended: "The day at that property. Show up, do the work, record it, and leave the next action obvious.",
    built: "Today lists the visits. Photos, notes, and materials stay on the visit. A new booking and a reminder can text the customer. Moving the day does not send its own text.",
    records: [
      { name: "visits", holds: "When you are at the property and the status of that stop." },
      { name: "visit_media", holds: "Photos taken on the visit, including before and after." },
    ],
    screenHref: "/app/my-work",
    screenLabel: "Open Today",
  },
  {
    id: "bill",
    label: "Invoice",
    kind: "branch",
    step: 7,
    intended: "The charge for the job. The customer can pay by card, and the receipt stays.",
    built: "The invoice is for the job. Converted from an estimate, it shows the approved lines, including only the chosen option on a Good/Better/Best estimate, and those lines add up to the subtotal. An equipment line on the estimate stays an equipment line on the invoice. A job has one open invoice: a second one on the same job is refused and points you to the one to edit, and Convert returns it instead of billing twice. A voided invoice can be replaced. A deposit is always its own deposit invoice, credited on the final invoice; an invoice has no deposit-due amount of its own, so the customer is asked for its balance. The customer opens a link and pays. What is still owed also shows on their home page. The invoice and estimate carry your logo; a wide logo that already says the business name is printed larger and the name is not repeated.",
    records: [
      { name: "invoices", holds: "The invoice, its total, and what has been paid." },
      { name: "payments", holds: "Each payment against that invoice." },
    ],
    screenHref: "/app/invoices",
    screenLabel: "Open Invoices",
  },
  {
    id: "history",
    label: "Property history",
    kind: "branch",
    step: 8,
    intended: "After the job, the customer gets a report they can keep, and the property remembers the work.",
    built: "You can publish a Job Report and text or email the link. Publishing is a step you take. It does not happen by itself. One page for the whole property is not built.",
    records: [
      { name: "portal_job_updates", holds: "The published report and the share link." },
      { name: "property_vault_items", holds: "Paint, models, filters, and the other details kept on the property." },
    ],
    screenHref: "/app/jobs",
    screenLabel: "Open Jobs",
  },
];

export const LENSES: MapNode[] = [
  {
    id: "today",
    label: "Today",
    kind: "lens",
    step: null,
    intended: "You are standing on a visit. The screen answers what to do at this property, then the next one.",
    built: "Today reads the visit. It does not create a second kind of job. Work for the day sits on the Visit bubble.",
    records: [{ name: "visits", holds: "Same visit record as the Visit branch." }],
    screenHref: "/app/my-work",
    screenLabel: "Open Today",
  },
  {
    id: "desk",
    label: "Desk",
    kind: "lens",
    step: null,
    intended: "You are in the office. The screen answers what money is open and what is happening tomorrow.",
    built: "Desk reads requests and invoices. It is a view of those bubbles, not a new one.",
    records: [
      { name: "invoices", holds: "Open balances, read from the Invoice branch." },
      { name: "booking_requests", holds: "New requests, read from the Request branch." },
    ],
    screenHref: "/app",
    screenLabel: "Open Desk",
  },
  {
    id: "customer",
    label: "Customer page",
    kind: "lens",
    step: null,
    intended: "The customer stands on their own property, estimates, invoices, and reports. They sign in with a link, not a password.",
    built: "The page shows the same records. It does not keep a separate copy.",
    records: [
      { name: "estimates", holds: "Estimates they can approve." },
      { name: "invoices", holds: "Invoices they can pay." },
      { name: "portal_job_updates", holds: "Reports published to them." },
    ],
    screenHref: "/portal/login",
    screenLabel: "Open customer sign-in",
  },
];

export const FLOOR: MapNode = {
  id: "floor",
  label: "Under the floor",
  kind: "floor",
  step: null,
  intended: "Plumbing the customer never sees: security, backups, and the tools that keep the app standing.",
  built: "This is not a step of a job. Work here is listed so it is not invisible, and so it is not mistaken for a new product surface.",
  records: [],
  screenHref: "/app/settings",
  screenLabel: "Open Settings",
};

export const EDGES: { from: string; to: string; label: string; meaning: string }[] = [
  { from: "request", to: "person", label: "creates", meaning: "Accepting the request creates the customer. The form by itself does not." },
  { from: "request", to: "house", label: "creates", meaning: "Accepting the request creates the property. The form by itself does not." },
  { from: "house", to: "quote", label: "priced on", meaning: "The price is for work at that property." },
  { from: "quote", to: "job", label: "approves", meaning: "The customer approving the estimate creates the job." },
  { from: "job", to: "visit", label: "scheduled as", meaning: "The job gets a day at the property." },
  { from: "visit", to: "bill", label: "charged on", meaning: "The invoice is for the job, and it follows the visit." },
  { from: "visit", to: "history", label: "written into", meaning: "What happened on the visit is what the property remembers." },
  { from: "bill", to: "history", label: "kept on", meaning: "The invoice and the receipt stay with the property." },
];

export const LENS_LIGHTS: Record<string, string[]> = {
  today: ["visit"],
  desk: ["request", "bill"],
  customer: ["house", "quote", "bill", "history"],
};

export const ALL_NODES: MapNode[] = [...BRANCHES, ...LENSES, FLOOR];

export const STATUS_LABEL: Record<WorkStatus, string> = {
  asked: "You asked",
  idea: "Idea",
  progress: "In the works",
  backlog: "Backlog",
  deferred: "Deferred",
};
