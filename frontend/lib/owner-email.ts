// The Cog owner's email column only chooses who gets reminder emails, which the server reads from the sheet itself.
// The CRM never shows it, so it can't be edited or saved. Leads keep the value, so saves can tell it didn't change.
export const OWNER_EMAIL_COLUMNS = ["POC email", "Cog POC Email"];

export const isOwnerEmail = (name: string) =>
  OWNER_EMAIL_COLUMNS.some((column) => column.toLowerCase() === name.trim().toLowerCase());
