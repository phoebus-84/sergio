// Checks for the fields of the machines file: each returns null when the value
// is right, else what is wrong with it. A provider's provision block is
// described with these, so a new provider brings its own fields as data.

export type Check = (value: unknown) => string | null;

export const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** The keys of an object that are not comments ("$…"). */
export const keys = (o: Record<string, unknown>) => Object.keys(o).filter((k) => !k.startsWith("$"));

const plainString = (v: unknown) => typeof v === "string" && v.trim() !== "" && !/[\n\0]/.test(v);

export const text: Check = (v) => (plainString(v) ? null : "is not a non-empty string");

/** A name given to a program as an argument: not one of its options, nor the address of a file or a page to read it from. */
export const argument: Check = (v) => text(v) ?? (/^(-|[a-z]+:\/\/)/i.test(v as string) ? "is not a name (it begins with \"-\", or is an address)" : null);

export const positive: Check = (v) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? null : "is not a positive number");

export const positiveInteger: Check = (v) => (Number.isInteger(v) && (v as number) > 0 ? null : "is not a positive whole number");

export const port: Check = (v) => (Number.isInteger(v) && (v as number) >= 1 && (v as number) <= 65535 ? null : "is not a port (1–65535)");

export const flag: Check = (v) => (typeof v === "boolean" ? null : "is not true or false");

export const url: Check = (v) => {
  if (typeof v !== "string") return "is not a URL";
  try {
    return /^https?:$/.test(new URL(v).protocol) ? null : "is not an http(s) URL";
  } catch {
    return "is not a URL";
  }
};

/** An https URL: any URL a credential is sent to (an API key in a header) is one of these, never plain http. */
export const secureUrl: Check = (v) => {
  if (typeof v !== "string") return "is not a URL";
  try {
    return new URL(v).protocol === "https:" ? null : "is not an https URL (a credential is sent to it)";
  } catch {
    return "is not a URL";
  }
};

/** A non-empty list of distinct non-empty strings, in order. */
export const texts: Check = (v) => {
  if (!Array.isArray(v) || v.length === 0 || !v.every(plainString)) return "is not a non-empty list of strings";
  return new Set(v).size === v.length ? null : "names one entry twice";
};

export const oneOf = (...values: string[]): Check => (v) => (typeof v === "string" && values.includes(v) ? null : `is not one of ${values.join(", ")}`);

/** A string matching `pattern`, described as `what`. */
export const matching = (pattern: RegExp, what: string): Check => (v) => (typeof v === "string" && pattern.test(v) ? null : `is not ${what}`);

/** Either check passes. */
export const either = (a: Check, b: Check, what: string): Check => (v) => (a(v) === null || b(v) === null ? null : `is not ${what}`);

/** A name that says it holds a secret: those stay in the environment, never in the file. */
export const SECRET_NAME = /KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|AUTH/i;

/** Environment variables for a machine: names and string values, none that looks like a secret. */
export const environment: Check = (v) => {
  if (!isObject(v)) return "is not an object of names and values";
  for (const [name, value] of Object.entries(v)) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) return `has ${name}, which is not a variable name`;
    if (SECRET_NAME.test(name)) return `has ${name}, which looks like a secret: secrets stay in the environment, never in the file`;
    if (typeof value !== "string" || /[\0]/.test(value)) return `has ${name}, whose value is not a string`;
  }
  return null;
};
