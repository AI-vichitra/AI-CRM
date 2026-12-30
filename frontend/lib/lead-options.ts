// The order in CRM_BUSINESS_RULES.md. The lead table and the edit window share it, so a stage
// picked in one can always be picked in the other.
export const STAGE_OPTIONS = [
  // "Lead",
  "Contacted",
  "Proposal to be Sent",
  "Proposal sent",
  "Negotiation",
  "Won",
  "Lost",
];

export const STATUS_OPTIONS = ["Hot", "Warm", "Cold"];
export const TABLE_STATUS_OPTIONS = [...STATUS_OPTIONS, "Discovery"];
export const INBOUND_STATUS_OPTIONS = [...TABLE_STATUS_OPTIONS, "Won"];

export const SOURCE_OPTIONS = [
  "Referral",
  "LinkedIn",
  "Website",
  "Inbound",
  "Internal",
  "Direct",
  "Direct mail",
  "Outbound",
  "Tender",
];

export const REQUIREMENT_OPTIONS = [
  "Social Media",
  "Website Design & Development",
  "Performance Marketing",
  "Branding",
  "Strategy",
  "AEO/GEO/SEO",
  "Influencer Marketing",
  "B2B",
  "Packaging",
  "ORM",
  "Creative Agency",
];

// The PR Leads tab has its own Requirement list. Custom values added there are stored separately
// (pr_requirement_options), so the two lists never mix.
export const PR_REQUIREMENT_OPTIONS = [
  "PR",
  "Video Production",
  "ATL",
  "BTL",
  "Recruitment and Training",
];

export const COG_POC_OPTIONS = [
  "Prachi",
  "Anoop",
  "Kanika",
  "Daksh",
  "Shaurya",
  "Deepakshi",
];

// Category ("Type of Project") has no tab-specific list like Requirement does -- one list, every tab.
export const CATEGORY_BASE_OPTIONS = ["Project", "Retainer"];

// The Government/Tender tab's own Stage pipeline - scoped to that tab only (see the admin Option
// Lists panel and TenderDashboardView). Unrelated to STAGE_OPTIONS above, which is Active/Internal/PR
// Leads' Stage field.
export const GOVT_TENDER_STAGE_OPTIONS = [
  "Tender Identified",
  "Under Review",
  "Qualification Check",
  "Bid Decision Pending",
  "Approved for Bidding",
  "Proposal Preparation",
  "Submitted",
  "Technical Evaluation",
  "Financial Evaluation",
  "Won",
  "Lost",
];
