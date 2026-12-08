export interface SheetData {
  headers: string[];
  rows: Record<string, any>[];
  total: number;
  hidden_count?: number;
  unhidden_count?: number;
  hidden_columns?: string[];
  sheet_tab?: string;
  configured: boolean;
  is_mock?: boolean;
  error?: string;
}

export interface Config {
  sheet_url: string;
  sheet_range: string;
  sheet_tabs?: string[];
  visible_columns: string[];
  column_order: string[];
  graphs: GraphConfig[];
  report_recipients?: string[];
  mandatory_columns?: string[];
  email_test_mode?: boolean;
  email_test_recipient?: string;
  email_prod_recipients?: string[];
  email_bcc_recipients?: string[];
  outbound_sources?: string[];
  inbound_sources?: string[];
  requirement_options?: string[];
  pr_requirement_options?: string[];
  category_options?: string[];
  cog_poc_options?: string[];
  govt_tender_stage_options?: string[];
}

export interface GraphConfig {
  id: string;
  type: "bar" | "line" | "pie" | "area";
  x_col: string;
  y_col: string;
  title: string;
}

export interface DashboardSummary {
  configured: boolean;
  kpis: { label: string; value: number | string; delta?: string | null }[];
  headers: string[];
  visible_columns: string[];
  column_order: string[];
  graphs: GraphConfig[];
  mandatory_columns?: string[];
  outbound_sources?: string[];
  inbound_sources?: string[];
  // Always present in this response, but null (not []) when the config key itself is absent -- that's
  // what tells the dashboard to fall back to the hardcoded presets instead of showing an empty picker.
  requirement_options?: string[] | null;
  pr_requirement_options?: string[] | null;
  category_options?: string[] | null;
  cog_poc_options?: string[] | null;
  govt_tender_stage_options?: string[] | null;
}

export interface Conversation {
  id: number;
  lead_id: string;
  lead_key?: string;
  date: string;
  conversation_type: "Call" | "WhatsApp" | "Email" | "Meeting" | string;
  message: string;
  created_at: string;
  author?: string;
}
