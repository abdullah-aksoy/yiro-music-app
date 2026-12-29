"use strict";

class HttpError extends Error {
  constructor(status, detail) {
    super(typeof detail === "string" ? detail : "Request error");
    this.status = status;
    this.detail = detail;
  }
}

const invalid = (field, msg) =>
  new HttpError(422, [{ type: "value_error", loc: ["request", field], msg }]);

/** Girdi alanlarını okur; hatalı değerde FastAPI ile aynı biçimde 422 döner. */
class Reader {
  constructor(source) {
    this.source = source && typeof source === "object" ? source : {};
  }

  has(name) {
    return this.source[name] !== undefined;
  }

  str(name, { required = false, min = 0, max = Infinity, fallback = null } = {}) {
    const v = this.source[name];
    if (v === undefined || v === null) {
      if (required) throw invalid(name, "Field required");
      return fallback;
    }
    if (typeof v !== "string") throw invalid(name, "Input should be a valid string");
    if (v.length < min) throw invalid(name, `String should have at least ${min} character(s)`);
    if (v.length > max) throw invalid(name, `String should have at most ${max} character(s)`);
    return v;
  }

  int(name, { required = false, min = -2147483648, max = 2147483647, fallback = null } = {}) {
    const v = this.source[name];
    if (v === undefined || v === null || v === "") {
      if (required) throw invalid(name, "Field required");
      return fallback;
    }
    const n = typeof v === "number" ? v : /^\s*[+-]?\d+\s*$/.test(String(v)) ? Number(v) : NaN;
    if (!Number.isInteger(n)) throw invalid(name, "Input should be a valid integer");
    if (n < min) throw invalid(name, `Input should be greater than or equal to ${min}`);
    if (n > max) throw invalid(name, `Input should be less than or equal to ${max}`);
    return n;
  }

  num(name, { min = -Infinity, max = Infinity, fallback = null } = {}) {
    const v = this.source[name];
    if (v === undefined) return fallback;
    const n = typeof v === "boolean" || v === null || v === "" ? NaN : Number(v);
    if (!Number.isFinite(n)) throw invalid(name, "Input should be a valid number");
    if (n < min || n > max) throw invalid(name, `Input should be between ${min} and ${max}`);
    return n;
  }

  bool(name, { required = false, fallback = null } = {}) {
    const v = this.source[name];
    if (v === undefined) {
      if (required) throw invalid(name, "Field required");
      return fallback;
    }
    if (typeof v === "boolean") return v;
    if (["true", "1", "on", "yes"].includes(String(v).toLowerCase())) return true;
    if (["false", "0", "off", "no"].includes(String(v).toLowerCase())) return false;
    throw invalid(name, "Input should be a valid boolean");
  }

  ids(name, max) {
    const v = this.source[name];
    if (!Array.isArray(v) || !v.length) throw invalid(name, "List should have at least 1 item");
    if (v.length > max) throw invalid(name, `List should have at most ${max} items`);
    if (!v.every(Number.isInteger)) throw invalid(name, "Input should be a list of integers");
    return v;
  }

  date(name, { required = false } = {}) {
    const v = this.str(name, { required });
    if (v === null) return null;
    // "+00:00" sorguda boşluğa dönüşebilir; saat dilimi yoksa UTC say.
    let raw = v.trim().replace(/ (\d{2}:\d{2})$/, "+$1");
    if (!/(z|[+-]\d{2}:?\d{2})$/i.test(raw)) raw += raw.includes("T") ? "Z" : "";
    const d = new Date(raw);
    if (Number.isNaN(d.getTime())) throw invalid(name, "Input should be a valid datetime");
    return d;
  }

  email(name) {
    const v = this.str(name, { required: true, max: 254 }).trim();
    if (!/^[^\s@<>"',;:()[\]\\]+@[^\s@.]+(\.[^\s@.]+)+$/.test(v)) {
      throw invalid(name, "value is not a valid email address");
    }
    const at = v.lastIndexOf("@");
    return v.slice(0, at) + v.slice(at).toLowerCase();
  }
}

const body = (req) => new Reader(req.body);
const query = (req) => new Reader(req.query);
const pathId = (req, name) => new Reader(req.params).int(name, { required: true });

module.exports = { HttpError, Reader, invalid, body, query, pathId };
