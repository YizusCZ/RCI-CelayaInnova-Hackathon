/**
 * Zero-dependency Zod-v4-compatible validation, type inference, and JSON Schema engine
 * built for native Node 26 TypeScript execution (`stripTypeScriptTypes` compatible).
 */

export interface ZodIssue {
  code: string;
  path: (string | number)[];
  message: string;
}

export class ZodError extends Error {
  readonly issues: ZodIssue[];

  constructor(issues: ZodIssue[]) {
    const summary = issues
      .map((iss) => {
        const loc = iss.path.length > 0 ? `${iss.path.join(".")}: ` : "";
        return `${loc}${iss.message}`;
      })
      .join("; ");
    super(summary || "Validation failed");
    this.name = "ZodError";
    this.issues = issues;
  }

  get errors(): ZodIssue[] {
    return this.issues;
  }

  flatten(): { formErrors: string[]; fieldErrors: Record<string, string[]> } {
    const formErrors: string[] = [];
    const fieldErrors: Record<string, string[]> = {};
    for (const issue of this.issues) {
      if (issue.path.length === 0) {
        formErrors.push(issue.message);
      } else {
        const key = String(issue.path[0]);
        if (!fieldErrors[key]) fieldErrors[key] = [];
        fieldErrors[key].push(issue.message);
      }
    }
    return { formErrors, fieldErrors };
  }
}

export interface SafeParseSuccess<Output> {
  success: true;
  data: Output;
  error?: undefined;
}

export interface SafeParseError {
  success: false;
  error: ZodError;
  data?: undefined;
}

export type SafeParseReturnType<Output> = SafeParseSuccess<Output> | SafeParseError;

export interface RefinementCtx {
  addIssue(issue: { code?: string; path?: (string | number)[]; message: string }): void;
}

export interface InternalParseResult<Output> {
  ok: boolean;
  value?: Output;
  issues?: ZodIssue[];
}

export type ZodTypeAny = ZodType<any, any>;
export type ZodRawShape = Record<string, ZodTypeAny>;

type Simplify<T> = { [K in keyof T]: T[K] } & {};

type OptionalOutputKeys<S extends ZodRawShape> = {
  [K in keyof S]: undefined extends S[K]["_output"] ? K : never;
}[keyof S];

type RequiredOutputKeys<S extends ZodRawShape> = Exclude<keyof S, OptionalOutputKeys<S>>;

export type ObjectOutput<S extends ZodRawShape> = Simplify<
  { [K in RequiredOutputKeys<S>]: S[K]["_output"] } & {
    [K in OptionalOutputKeys<S>]?: S[K]["_output"];
  }
>;

type OptionalInputKeys<S extends ZodRawShape> = {
  [K in keyof S]: undefined extends S[K]["_input"] ? K : never;
}[keyof S];

type RequiredInputKeys<S extends ZodRawShape> = Exclude<keyof S, OptionalInputKeys<S>>;

export type ObjectInput<S extends ZodRawShape> = Simplify<
  { [K in RequiredInputKeys<S>]: S[K]["_input"] } & {
    [K in OptionalInputKeys<S>]?: S[K]["_input"];
  }
>;

export abstract class ZodType<Output = unknown, Input = Output> {
  declare readonly _output: Output;
  declare readonly _input: Input;
  protected _description?: string;

  abstract _parse(input: unknown, path: (string | number)[]): InternalParseResult<Output>;
  abstract _toJsonSchema(): Record<string, unknown>;

  isOptionalField(): boolean {
    return false;
  }

  describe(description: string): this {
    this._description = description;
    return this;
  }

  protected _withDescription(schema: Record<string, unknown>): Record<string, unknown> {
    if (this._description !== undefined) {
      return { ...schema, description: this._description };
    }
    return schema;
  }

  safeParse(input: unknown): SafeParseReturnType<Output> {
    const res = this._parse(input, []);
    if (res.ok) {
      return { success: true, data: res.value as Output };
    }
    return { success: false, error: new ZodError(res.issues ?? []) };
  }

  parse(input: unknown): Output {
    const res = this.safeParse(input);
    if (!res.success) {
      throw res.error;
    }
    return res.data;
  }

  optional(): ZodOptional<this> {
    return new ZodOptional(this);
  }

  nullable(): ZodNullable<this> {
    return new ZodNullable(this);
  }

  nullish(): ZodOptional<ZodNullable<this>> {
    return new ZodOptional(new ZodNullable(this));
  }

  default(defaultValue: Output | (() => Output)): ZodDefault<this> {
    return new ZodDefault(this, defaultValue);
  }

  array(): ZodArray<this> {
    return new ZodArray(this);
  }

  or<Other extends ZodTypeAny>(other: Other): ZodUnion<readonly [this, Other]> {
    return new ZodUnion([this, other] as const);
  }

  pipe<Target extends ZodTypeAny>(target: Target): ZodPipe<this, Target> {
    return new ZodPipe(this, target);
  }

  transform<NewOut>(fn: (val: Output) => NewOut): ZodTransform<this, NewOut> {
    return new ZodTransform(this, fn);
  }

  refine(
    check: (val: Output) => boolean,
    messageOrOpts?: string | { message?: string; path?: (string | number)[] },
  ): ZodRefinement<this> {
    const message =
      typeof messageOrOpts === "string"
        ? messageOrOpts
        : (messageOrOpts?.message ?? "Invalid value");
    const extraPath = typeof messageOrOpts === "object" ? (messageOrOpts?.path ?? []) : [];
    return new ZodRefinement(this, (val, ctx) => {
      if (!check(val)) {
        ctx.addIssue({ code: "custom", path: extraPath, message });
      }
    });
  }

  superRefine(fn: (val: Output, ctx: RefinementCtx) => void): ZodRefinement<this> {
    return new ZodRefinement(this, fn);
  }

  readonly(): this {
    return this;
  }
}

// ============================================================================
// Wrappers & Combinators
// ============================================================================

export class ZodOptional<Inner extends ZodTypeAny> extends ZodType<
  Inner["_output"] | undefined,
  Inner["_input"] | undefined
> {
  readonly inner: Inner;

  constructor(inner: Inner) {
    super();
    this.inner = inner;
  }

  override isOptionalField(): boolean {
    return true;
  }

  _parse(input: unknown, path: (string | number)[]): InternalParseResult<Inner["_output"] | undefined> {
    if (input === undefined) {
      return { ok: true, value: undefined };
    }
    return this.inner._parse(input, path);
  }

  _toJsonSchema(): Record<string, unknown> {
    return this._withDescription(this.inner._toJsonSchema());
  }
}

export class ZodNullable<Inner extends ZodTypeAny> extends ZodType<
  Inner["_output"] | null,
  Inner["_input"] | null
> {
  readonly inner: Inner;

  constructor(inner: Inner) {
    super();
    this.inner = inner;
  }

  _parse(input: unknown, path: (string | number)[]): InternalParseResult<Inner["_output"] | null> {
    if (input === null) {
      return { ok: true, value: null };
    }
    return this.inner._parse(input, path);
  }

  _toJsonSchema(): Record<string, unknown> {
    return this._withDescription({
      anyOf: [this.inner._toJsonSchema(), { type: "null" }],
    });
  }
}

export class ZodDefault<Inner extends ZodTypeAny> extends ZodType<
  Exclude<Inner["_output"], undefined>,
  Inner["_input"] | undefined
> {
  readonly inner: Inner;
  private readonly _defaultGetter: () => Inner["_output"];

  constructor(inner: Inner, defaultValue: Inner["_output"] | (() => Inner["_output"])) {
    super();
    this.inner = inner;
    this._defaultGetter =
      typeof defaultValue === "function"
        ? (defaultValue as () => Inner["_output"])
        : () => defaultValue;
  }

  override isOptionalField(): boolean {
    return true;
  }

  _parse(
    input: unknown,
    path: (string | number)[],
  ): InternalParseResult<Exclude<Inner["_output"], undefined>> {
    if (input === undefined) {
      const val = this._defaultGetter();
      return { ok: true, value: val as Exclude<Inner["_output"], undefined> };
    }
    return this.inner._parse(input, path) as InternalParseResult<
      Exclude<Inner["_output"], undefined>
    >;
  }

  _toJsonSchema(): Record<string, unknown> {
    const base = this.inner._toJsonSchema();
    return this._withDescription({ ...base, default: this._defaultGetter() });
  }
}

export class ZodRefinement<Inner extends ZodTypeAny> extends ZodType<
  Inner["_output"],
  Inner["_input"]
> {
  readonly inner: Inner;
  // Bivariant method-style signature: a plain function-typed property would make `Inner`
  // contravariant (hence invariant) and break `ZodString extends ZodTypeAny` checks.
  private readonly _refiner: { bivarianceHack(val: Inner["_output"], ctx: RefinementCtx): void }["bivarianceHack"];

  constructor(inner: Inner, refiner: (val: Inner["_output"], ctx: RefinementCtx) => void) {
    super();
    this.inner = inner;
    this._refiner = refiner;
  }

  override isOptionalField(): boolean {
    return this.inner.isOptionalField();
  }

  _parse(input: unknown, path: (string | number)[]): InternalParseResult<Inner["_output"]> {
    const base = this.inner._parse(input, path);
    if (!base.ok) return base;
    const issues: ZodIssue[] = [];
    this._refiner(base.value as Inner["_output"], {
      addIssue: (iss) => {
        issues.push({
          code: iss.code ?? "custom",
          path: [...path, ...(iss.path ?? [])],
          message: iss.message,
        });
      },
    });
    if (issues.length > 0) {
      return { ok: false, issues };
    }
    return base;
  }

  _toJsonSchema(): Record<string, unknown> {
    return this._withDescription(this.inner._toJsonSchema());
  }
}

export class ZodTransform<Inner extends ZodTypeAny, NewOut> extends ZodType<
  NewOut,
  Inner["_input"]
> {
  readonly inner: Inner;
  // Bivariant method-style signature (see ZodRefinement._refiner).
  private readonly _fn: { bivarianceHack(val: Inner["_output"]): NewOut }["bivarianceHack"];

  constructor(inner: Inner, fn: (val: Inner["_output"]) => NewOut) {
    super();
    this.inner = inner;
    this._fn = fn;
  }

  override isOptionalField(): boolean {
    return this.inner.isOptionalField();
  }

  _parse(input: unknown, path: (string | number)[]): InternalParseResult<NewOut> {
    const base = this.inner._parse(input, path);
    if (!base.ok) return { ok: false, issues: base.issues };
    try {
      return { ok: true, value: this._fn(base.value as Inner["_output"]) };
    } catch (err) {
      return {
        ok: false,
        issues: [
          {
            code: "custom",
            path,
            message: err instanceof Error ? err.message : "Transform failed",
          },
        ],
      };
    }
  }

  _toJsonSchema(): Record<string, unknown> {
    return this._withDescription(this.inner._toJsonSchema());
  }
}

export class ZodPipe<Source extends ZodTypeAny, Target extends ZodTypeAny> extends ZodType<
  Target["_output"],
  Source["_input"]
> {
  readonly source: Source;
  readonly target: Target;

  constructor(source: Source, target: Target) {
    super();
    this.source = source;
    this.target = target;
  }

  _parse(input: unknown, path: (string | number)[]): InternalParseResult<Target["_output"]> {
    const first = this.source._parse(input, path);
    if (!first.ok) return { ok: false, issues: first.issues };
    return this.target._parse(first.value, path);
  }

  _toJsonSchema(): Record<string, unknown> {
    return this._withDescription(this.target._toJsonSchema());
  }
}

// ============================================================================
// Primitives
// ============================================================================

const UUID_REGEX =
  /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}|00000000-0000-0000-0000-000000000000)$/i;
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const ISO_DATETIME_UTC_REGEX = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/;
const ISO_DATETIME_OFFSET_REGEX =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;

type StringStep =
  | { kind: "transform"; fn: (s: string) => string }
  | { kind: "check"; fn: (s: string) => boolean; message: string; meta?: Record<string, unknown> };

export class ZodString extends ZodType<string, string> {
  private readonly _steps: readonly StringStep[];
  private readonly _coerce: boolean;

  constructor(steps: readonly StringStep[] = [], coerce = false) {
    super();
    this._steps = steps;
    this._coerce = coerce;
  }

  private _clone(step: StringStep): ZodString {
    const next = new ZodString([...this._steps, step], this._coerce);
    next._description = this._description;
    return next;
  }

  trim(): ZodString {
    return this._clone({ kind: "transform", fn: (s) => s.trim() });
  }

  toLowerCase(): ZodString {
    return this._clone({ kind: "transform", fn: (s) => s.toLowerCase() });
  }

  toUpperCase(): ZodString {
    return this._clone({ kind: "transform", fn: (s) => s.toUpperCase() });
  }

  min(minLen: number, message?: string): ZodString {
    return this._clone({
      kind: "check",
      fn: (s) => s.length >= minLen,
      message: message ?? `String must contain at least ${minLen} character(s)`,
      meta: { minLength: minLen },
    });
  }

  max(maxLen: number, message?: string): ZodString {
    return this._clone({
      kind: "check",
      fn: (s) => s.length <= maxLen,
      message: message ?? `String must contain at most ${maxLen} character(s)`,
      meta: { maxLength: maxLen },
    });
  }

  length(exactLen: number, message?: string): ZodString {
    return this._clone({
      kind: "check",
      fn: (s) => s.length === exactLen,
      message: message ?? `String must contain exactly ${exactLen} character(s)`,
      meta: { minLength: exactLen, maxLength: exactLen },
    });
  }

  nonempty(message?: string): ZodString {
    return this.min(1, message ?? "String cannot be empty");
  }

  email(message?: string): ZodString {
    return this._clone({
      kind: "check",
      fn: (s) => EMAIL_REGEX.test(s),
      message: message ?? "Invalid email address",
      meta: { format: "email" },
    });
  }

  url(message?: string): ZodString {
    return this._clone({
      kind: "check",
      fn: (s) => {
        try {
          const parsed = new URL(s);
          return parsed.protocol.length > 1;
        } catch {
          return false;
        }
      },
      message: message ?? "Invalid URL",
      meta: { format: "uri" },
    });
  }

  uuid(message?: string): ZodString {
    return this._clone({
      kind: "check",
      fn: (s) => UUID_REGEX.test(s),
      message: message ?? "Invalid UUID",
      meta: { format: "uuid" },
    });
  }

  datetime(opts?: { offset?: boolean; message?: string } | string): ZodString {
    const allowOffset = typeof opts === "object" ? Boolean(opts?.offset) : false;
    const message =
      typeof opts === "string" ? opts : (opts?.message ?? "Invalid ISO 8601 datetime");
    const pattern = allowOffset ? ISO_DATETIME_OFFSET_REGEX : ISO_DATETIME_UTC_REGEX;
    return this._clone({
      kind: "check",
      fn: (s) => pattern.test(s) && !Number.isNaN(Date.parse(s)),
      message,
      meta: { format: "date-time" },
    });
  }

  regex(pattern: RegExp, message?: string): ZodString {
    return this._clone({
      kind: "check",
      fn: (s) => {
        pattern.lastIndex = 0;
        return pattern.test(s);
      },
      message: message ?? `Invalid string format: expected ${pattern}`,
      meta: { pattern: pattern.source },
    });
  }

  startsWith(prefix: string, message?: string): ZodString {
    return this._clone({
      kind: "check",
      fn: (s) => s.startsWith(prefix),
      message: message ?? `String must start with "${prefix}"`,
    });
  }

  endsWith(suffix: string, message?: string): ZodString {
    return this._clone({
      kind: "check",
      fn: (s) => s.endsWith(suffix),
      message: message ?? `String must end with "${suffix}"`,
    });
  }

  includes(substr: string, message?: string): ZodString {
    return this._clone({
      kind: "check",
      fn: (s) => s.includes(substr),
      message: message ?? `String must include "${substr}"`,
    });
  }

  _parse(input: unknown, path: (string | number)[]): InternalParseResult<string> {
    let current: unknown = input;
    if (this._coerce && current !== undefined && current !== null) {
      current = String(current);
    }
    if (typeof current !== "string") {
      return {
        ok: false,
        issues: [
          {
            code: "invalid_type",
            path,
            message: `Expected string, received ${current === null ? "null" : typeof current}`,
          },
        ],
      };
    }

    let value = current;
    const issues: ZodIssue[] = [];
    for (const step of this._steps) {
      if (step.kind === "transform") {
        value = step.fn(value);
      } else if (!step.fn(value)) {
        issues.push({ code: "invalid_string", path, message: step.message });
      }
    }
    if (issues.length > 0) return { ok: false, issues };
    return { ok: true, value };
  }

  _toJsonSchema(): Record<string, unknown> {
    const schema: Record<string, unknown> = { type: "string" };
    for (const step of this._steps) {
      if (step.kind === "check" && step.meta) {
        Object.assign(schema, step.meta);
      }
    }
    return this._withDescription(schema);
  }
}

interface NumberCheck {
  fn: (n: number) => boolean;
  message: string;
  meta?: Record<string, unknown>;
}

export class ZodNumber extends ZodType<number, number> {
  private readonly _checks: readonly NumberCheck[];
  private readonly _coerce: boolean;
  private readonly _isInt: boolean;

  constructor(checks: readonly NumberCheck[] = [], coerce = false, isInt = false) {
    super();
    this._checks = checks;
    this._coerce = coerce;
    this._isInt = isInt;
  }

  private _clone(check: NumberCheck, isInt = this._isInt): ZodNumber {
    const next = new ZodNumber([...this._checks, check], this._coerce, isInt);
    next._description = this._description;
    return next;
  }

  int(message?: string): ZodNumber {
    return this._clone(
      {
        fn: (n) => Number.isInteger(n),
        message: message ?? "Expected integer, received float",
      },
      true,
    );
  }

  positive(message?: string): ZodNumber {
    return this._clone({
      fn: (n) => n > 0,
      message: message ?? "Number must be greater than 0",
      meta: { exclusiveMinimum: 0 },
    });
  }

  nonnegative(message?: string): ZodNumber {
    return this._clone({
      fn: (n) => n >= 0,
      message: message ?? "Number must be greater than or equal to 0",
      meta: { minimum: 0 },
    });
  }

  negative(message?: string): ZodNumber {
    return this._clone({
      fn: (n) => n < 0,
      message: message ?? "Number must be less than 0",
      meta: { exclusiveMaximum: 0 },
    });
  }

  nonpositive(message?: string): ZodNumber {
    return this._clone({
      fn: (n) => n <= 0,
      message: message ?? "Number must be less than or equal to 0",
      meta: { maximum: 0 },
    });
  }

  min(minVal: number, message?: string): ZodNumber {
    return this._clone({
      fn: (n) => n >= minVal,
      message: message ?? `Number must be greater than or equal to ${minVal}`,
      meta: { minimum: minVal },
    });
  }

  gte(minVal: number, message?: string): ZodNumber {
    return this.min(minVal, message);
  }

  max(maxVal: number, message?: string): ZodNumber {
    return this._clone({
      fn: (n) => n <= maxVal,
      message: message ?? `Number must be less than or equal to ${maxVal}`,
      meta: { maximum: maxVal },
    });
  }

  lte(maxVal: number, message?: string): ZodNumber {
    return this.max(maxVal, message);
  }

  gt(val: number, message?: string): ZodNumber {
    return this._clone({
      fn: (n) => n > val,
      message: message ?? `Number must be strictly greater than ${val}`,
      meta: { exclusiveMinimum: val },
    });
  }

  lt(val: number, message?: string): ZodNumber {
    return this._clone({
      fn: (n) => n < val,
      message: message ?? `Number must be strictly less than ${val}`,
      meta: { exclusiveMaximum: val },
    });
  }

  finite(message?: string): ZodNumber {
    return this._clone({
      fn: (n) => Number.isFinite(n),
      message: message ?? "Number must be finite",
    });
  }

  _parse(input: unknown, path: (string | number)[]): InternalParseResult<number> {
    let candidate: unknown = input;
    if (this._coerce) {
      if (typeof candidate === "string") {
        const trimmed = candidate.trim();
        candidate = trimmed.length === 0 ? Number.NaN : Number(trimmed);
      } else if (typeof candidate === "bigint") {
        candidate = Number(candidate);
      }
    }

    if (typeof candidate !== "number" || !Number.isFinite(candidate)) {
      return {
        ok: false,
        issues: [
          {
            code: "invalid_type",
            path,
            message: `Expected finite number, received ${input === null ? "null" : typeof input}`,
          },
        ],
      };
    }

    const issues: ZodIssue[] = [];
    for (const check of this._checks) {
      if (!check.fn(candidate)) {
        issues.push({ code: "invalid_number", path, message: check.message });
      }
    }
    if (issues.length > 0) return { ok: false, issues };
    return { ok: true, value: candidate };
  }

  _toJsonSchema(): Record<string, unknown> {
    const schema: Record<string, unknown> = { type: this._isInt ? "integer" : "number" };
    for (const check of this._checks) {
      if (check.meta) Object.assign(schema, check.meta);
    }
    return this._withDescription(schema);
  }
}

export class ZodBoolean extends ZodType<boolean, boolean> {
  private readonly _coerce: boolean;

  constructor(coerce = false) {
    super();
    this._coerce = coerce;
  }

  _parse(input: unknown, path: (string | number)[]): InternalParseResult<boolean> {
    const val = this._coerce ? Boolean(input) : input;
    if (typeof val !== "boolean") {
      return {
        ok: false,
        issues: [
          {
            code: "invalid_type",
            path,
            message: `Expected boolean, received ${input === null ? "null" : typeof input}`,
          },
        ],
      };
    }
    return { ok: true, value: val };
  }

  _toJsonSchema(): Record<string, unknown> {
    return this._withDescription({ type: "boolean" });
  }
}

export type PrimitiveLiteral = string | number | boolean | null | undefined;

export class ZodLiteral<T extends PrimitiveLiteral> extends ZodType<T, T> {
  readonly value: T;

  constructor(value: T) {
    super();
    this.value = value;
  }

  _parse(input: unknown, path: (string | number)[]): InternalParseResult<T> {
    if (!Object.is(input, this.value)) {
      return {
        ok: false,
        issues: [
          {
            code: "invalid_literal",
            path,
            message: `Expected literal ${JSON.stringify(this.value)}, received ${JSON.stringify(input)}`,
          },
        ],
      };
    }
    return { ok: true, value: this.value };
  }

  _toJsonSchema(): Record<string, unknown> {
    if (this.value === null) {
      return this._withDescription({ type: "null" });
    }
    return this._withDescription({
      type: typeof this.value,
      const: this.value,
    });
  }
}

export class ZodEnum<T extends readonly [string, ...string[]]> extends ZodType<
  T[number],
  T[number]
> {
  readonly options: T;
  readonly enum: { readonly [K in T[number]]: K };
  private readonly _set: ReadonlySet<string>;

  constructor(options: T) {
    super();
    this.options = options;
    this._set = new Set(options);
    const map: Record<string, string> = {};
    for (const opt of options) {
      map[opt] = opt;
    }
    this.enum = map as { readonly [K in T[number]]: K };
  }

  _parse(input: unknown, path: (string | number)[]): InternalParseResult<T[number]> {
    if (typeof input !== "string" || !this._set.has(input)) {
      return {
        ok: false,
        issues: [
          {
            code: "invalid_enum_value",
            path,
            message: `Invalid enum value ${JSON.stringify(input)}. Expected one of: ${this.options.join(" | ")}`,
          },
        ],
      };
    }
    return { ok: true, value: input as T[number] };
  }

  _toJsonSchema(): Record<string, unknown> {
    return this._withDescription({
      type: "string",
      enum: [...this.options],
    });
  }
}

export class ZodUnknown extends ZodType<unknown, unknown> {
  _parse(input: unknown): InternalParseResult<unknown> {
    return { ok: true, value: input };
  }
  _toJsonSchema(): Record<string, unknown> {
    return this._withDescription({});
  }
}

export class ZodAny extends ZodType<any, any> {
  _parse(input: unknown): InternalParseResult<any> {
    return { ok: true, value: input };
  }
  _toJsonSchema(): Record<string, unknown> {
    return this._withDescription({});
  }
}

export class ZodNull extends ZodType<null, null> {
  _parse(input: unknown, path: (string | number)[]): InternalParseResult<null> {
    if (input !== null) {
      return {
        ok: false,
        issues: [{ code: "invalid_type", path, message: "Expected null" }],
      };
    }
    return { ok: true, value: null };
  }
  _toJsonSchema(): Record<string, unknown> {
    return this._withDescription({ type: "null" });
  }
}

// ============================================================================
// Collections & Composite Types
// ============================================================================

interface ArrayCheck {
  fn: (arr: unknown[]) => boolean;
  message: string;
  meta?: Record<string, unknown>;
}

export class ZodArray<Element extends ZodTypeAny> extends ZodType<
  Element["_output"][],
  Element["_input"][]
> {
  readonly element: Element;
  private readonly _checks: readonly ArrayCheck[];

  constructor(element: Element, checks: readonly ArrayCheck[] = []) {
    super();
    this.element = element;
    this._checks = checks;
  }

  private _clone(check: ArrayCheck): ZodArray<Element> {
    const next = new ZodArray(this.element, [...this._checks, check]);
    next._description = this._description;
    return next;
  }

  min(minLen: number, message?: string): ZodArray<Element> {
    return this._clone({
      fn: (a) => a.length >= minLen,
      message: message ?? `Array must contain at least ${minLen} element(s)`,
      meta: { minItems: minLen },
    });
  }

  max(maxLen: number, message?: string): ZodArray<Element> {
    return this._clone({
      fn: (a) => a.length <= maxLen,
      message: message ?? `Array must contain at most ${maxLen} element(s)`,
      meta: { maxItems: maxLen },
    });
  }

  length(exactLen: number, message?: string): ZodArray<Element> {
    return this._clone({
      fn: (a) => a.length === exactLen,
      message: message ?? `Array must contain exactly ${exactLen} element(s)`,
      meta: { minItems: exactLen, maxItems: exactLen },
    });
  }

  nonempty(message?: string): ZodArray<Element> {
    return this.min(1, message ?? "Array cannot be empty");
  }

  _parse(input: unknown, path: (string | number)[]): InternalParseResult<Element["_output"][]> {
    if (!Array.isArray(input)) {
      return {
        ok: false,
        issues: [
          {
            code: "invalid_type",
            path,
            message: `Expected array, received ${input === null ? "null" : typeof input}`,
          },
        ],
      };
    }

    const issues: ZodIssue[] = [];
    for (const check of this._checks) {
      if (!check.fn(input)) {
        issues.push({ code: "invalid_array", path, message: check.message });
      }
    }

    const out: Element["_output"][] = [];
    for (let i = 0; i < input.length; i += 1) {
      const itemRes = this.element._parse(input[i], [...path, i]);
      if (itemRes.ok) {
        out.push(itemRes.value);
      } else if (itemRes.issues) {
        issues.push(...itemRes.issues);
      }
    }

    if (issues.length > 0) return { ok: false, issues };
    return { ok: true, value: out };
  }

  _toJsonSchema(): Record<string, unknown> {
    const schema: Record<string, unknown> = {
      type: "array",
      items: this.element._toJsonSchema(),
    };
    for (const check of this._checks) {
      if (check.meta) Object.assign(schema, check.meta);
    }
    return this._withDescription(schema);
  }
}

type UnknownKeysMode = "strip" | "strict" | "passthrough";

export class ZodObject<Shape extends ZodRawShape> extends ZodType<
  ObjectOutput<Shape>,
  ObjectInput<Shape>
> {
  readonly shape: Shape;
  private readonly _unknownKeys: UnknownKeysMode;
  private readonly _strictMessage?: string;

  constructor(shape: Shape, unknownKeys: UnknownKeysMode = "strip", strictMessage?: string) {
    super();
    this.shape = shape;
    this._unknownKeys = unknownKeys;
    this._strictMessage = strictMessage;
  }

  strict(message?: string): ZodObject<Shape> {
    const next = new ZodObject(this.shape, "strict", message);
    next._description = this._description;
    return next;
  }

  passthrough(): ZodObject<Shape> {
    const next = new ZodObject(this.shape, "passthrough");
    next._description = this._description;
    return next;
  }

  strip(): ZodObject<Shape> {
    const next = new ZodObject(this.shape, "strip");
    next._description = this._description;
    return next;
  }

  partial(): ZodObject<{ [K in keyof Shape]: ZodOptional<Shape[K]> }> {
    const nextShape: Record<string, ZodTypeAny> = {};
    for (const [k, v] of Object.entries(this.shape)) {
      nextShape[k] = v instanceof ZodOptional ? v : new ZodOptional(v);
    }
    return new ZodObject(
      nextShape as { [K in keyof Shape]: ZodOptional<Shape[K]> },
      this._unknownKeys,
      this._strictMessage,
    );
  }

  extend<Ext extends ZodRawShape>(
    extension: Ext,
  ): ZodObject<Simplify<Omit<Shape, keyof Ext> & Ext>> {
    return new ZodObject(
      { ...this.shape, ...extension } as Simplify<Omit<Shape, keyof Ext> & Ext>,
      this._unknownKeys,
      this._strictMessage,
    );
  }

  merge<Other extends ZodObject<any>>(
    other: Other,
  ): ZodObject<Simplify<Omit<Shape, keyof Other["shape"]> & Other["shape"]>> {
    return this.extend(other.shape) as unknown as ZodObject<Simplify<Omit<Shape, keyof Other["shape"]> & Other["shape"]>>;
  }

  _parse(input: unknown, path: (string | number)[]): InternalParseResult<ObjectOutput<Shape>> {
    if (typeof input !== "object" || input === null || Array.isArray(input)) {
      return {
        ok: false,
        issues: [
          {
            code: "invalid_type",
            path,
            message: `Expected object, received ${input === null ? "null" : Array.isArray(input) ? "array" : typeof input}`,
          },
        ],
      };
    }

    const raw = input as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    const issues: ZodIssue[] = [];

    for (const [key, fieldSchema] of Object.entries(this.shape)) {
      const res = fieldSchema._parse(raw[key], [...path, key]);
      if (res.ok) {
        if (res.value !== undefined || key in raw) {
          out[key] = res.value;
        }
      } else if (res.issues) {
        issues.push(...res.issues);
      }
    }

    if (this._unknownKeys !== "strip") {
      const extraKeys = Object.keys(raw).filter((k) => !(k in this.shape));
      if (extraKeys.length > 0) {
        if (this._unknownKeys === "strict") {
          issues.push({
            code: "unrecognized_keys",
            path,
            message:
              this._strictMessage ?? `Unrecognized key(s) in object: ${extraKeys.join(", ")}`,
          });
        } else if (this._unknownKeys === "passthrough") {
          for (const k of extraKeys) {
            out[k] = raw[k];
          }
        }
      }
    }

    if (issues.length > 0) return { ok: false, issues };
    return { ok: true, value: out as ObjectOutput<Shape> };
  }

  _toJsonSchema(): Record<string, unknown> {
    const properties: Record<string, unknown> = {};
    const required: string[] = [];

    for (const [key, fieldSchema] of Object.entries(this.shape)) {
      properties[key] = fieldSchema._toJsonSchema();
      if (!fieldSchema.isOptionalField()) {
        required.push(key);
      }
    }

    const schema: Record<string, unknown> = {
      type: "object",
      properties,
      additionalProperties: this._unknownKeys === "passthrough",
    };
    if (required.length > 0) {
      schema.required = required;
    }
    return this._withDescription(schema);
  }
}

export class ZodRecord<
  KeySchema extends ZodType<string, any>,
  ValueSchema extends ZodTypeAny,
> extends ZodType<
  Record<KeySchema["_output"], ValueSchema["_output"]>,
  Record<KeySchema["_input"], ValueSchema["_input"]>
> {
  readonly keySchema: KeySchema;
  readonly valueSchema: ValueSchema;

  constructor(keySchema: KeySchema, valueSchema: ValueSchema) {
    super();
    this.keySchema = keySchema;
    this.valueSchema = valueSchema;
  }

  _parse(
    input: unknown,
    path: (string | number)[],
  ): InternalParseResult<Record<KeySchema["_output"], ValueSchema["_output"]>> {
    if (typeof input !== "object" || input === null || Array.isArray(input)) {
      return {
        ok: false,
        issues: [{ code: "invalid_type", path, message: "Expected record object" }],
      };
    }
    const out: Record<string, unknown> = {};
    const issues: ZodIssue[] = [];
    for (const [k, v] of Object.entries(input as Record<string, unknown>)) {
      const kRes = this.keySchema._parse(k, [...path, k]);
      if (!kRes.ok && kRes.issues) {
        issues.push(...kRes.issues);
        continue;
      }
      const vRes = this.valueSchema._parse(v, [...path, k]);
      if (vRes.ok) {
        out[kRes.value as string] = vRes.value;
      } else if (vRes.issues) {
        issues.push(...vRes.issues);
      }
    }
    if (issues.length > 0) return { ok: false, issues };
    return {
      ok: true,
      value: out as Record<KeySchema["_output"], ValueSchema["_output"]>,
    };
  }

  _toJsonSchema(): Record<string, unknown> {
    return this._withDescription({
      type: "object",
      additionalProperties: this.valueSchema._toJsonSchema(),
    });
  }
}

export class ZodUnion<
  Options extends readonly [ZodTypeAny, ...ZodTypeAny[]],
> extends ZodType<Options[number]["_output"], Options[number]["_input"]> {
  readonly options: Options;

  constructor(options: Options) {
    super();
    this.options = options;
  }

  _parse(
    input: unknown,
    path: (string | number)[],
  ): InternalParseResult<Options[number]["_output"]> {
    const branchIssues: ZodIssue[] = [];
    for (const option of this.options) {
      const res = option._parse(input, path);
      if (res.ok) return res;
      if (res.issues) branchIssues.push(...res.issues);
    }
    return {
      ok: false,
      issues: [
        {
          code: "invalid_union",
          path,
          message:
            branchIssues[0]?.message ?? "Input did not match any member of the union schema",
        },
      ],
    };
  }

  _toJsonSchema(): Record<string, unknown> {
    return this._withDescription({
      anyOf: this.options.map((opt) => opt._toJsonSchema()),
    });
  }
}

export class ZodDiscriminatedUnion<
  Discriminator extends string,
  Options extends readonly [ZodObject<any>, ...ZodObject<any>[]],
> extends ZodType<Options[number]["_output"], Options[number]["_input"]> {
  readonly discriminator: Discriminator;
  readonly options: Options;
  private readonly _byTag: Map<unknown, ZodObject<any>>;

  constructor(discriminator: Discriminator, options: Options) {
    super();
    this.discriminator = discriminator;
    this.options = options;
    this._byTag = new Map();
    for (const opt of options) {
      const discField = opt.shape[discriminator];
      if (discField instanceof ZodLiteral) {
        this._byTag.set(discField.value, opt);
      } else if (discField instanceof ZodEnum) {
        for (const v of discField.options) {
          this._byTag.set(v, opt);
        }
      }
    }
  }

  _parse(
    input: unknown,
    path: (string | number)[],
  ): InternalParseResult<Options[number]["_output"]> {
    if (typeof input !== "object" || input === null || Array.isArray(input)) {
      return {
        ok: false,
        issues: [{ code: "invalid_type", path, message: "Expected object for discriminated union" }],
      };
    }
    const tag = (input as Record<string, unknown>)[this.discriminator];
    const matched = this._byTag.get(tag);
    if (!matched) {
      return {
        ok: false,
        issues: [
          {
            code: "invalid_union_discriminator",
            path: [...path, this.discriminator],
            message: `Invalid discriminator value ${JSON.stringify(tag)} for "${this.discriminator}"`,
          },
        ],
      };
    }
    return matched._parse(input, path);
  }

  _toJsonSchema(): Record<string, unknown> {
    return this._withDescription({
      oneOf: this.options.map((opt) => opt._toJsonSchema()),
      discriminator: { propertyName: this.discriminator },
    });
  }
}

// ============================================================================
// Public Builder Namespace `z`
// ============================================================================

function recordBuilder<V extends ZodTypeAny>(valueSchema: V): ZodRecord<ZodString, V>;
function recordBuilder<K extends ZodType<string, any>, V extends ZodTypeAny>(
  keySchema: K,
  valueSchema: V,
): ZodRecord<K, V>;
function recordBuilder(
  first: ZodTypeAny,
  second?: ZodTypeAny,
): ZodRecord<ZodType<string, any>, ZodTypeAny> {
  if (second === undefined) {
    return new ZodRecord(new ZodString(), first);
  }
  return new ZodRecord(first as ZodType<string, any>, second);
}

export function toJSONSchema(schema: ZodTypeAny): Record<string, unknown> {
  return {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    ...schema._toJsonSchema(),
  };
}

export const z = {
  ZodError,
  ZodType,
  string: () => new ZodString(),
  number: () => new ZodNumber(),
  boolean: () => new ZodBoolean(),
  null: () => new ZodNull(),
  unknown: () => new ZodUnknown(),
  any: () => new ZodAny(),
  literal: <const T extends PrimitiveLiteral>(value: T) => new ZodLiteral(value),
  enum: <const T extends readonly [string, ...string[]]>(options: T) => new ZodEnum(options),
  array: <E extends ZodTypeAny>(element: E) => new ZodArray(element),
  object: <S extends ZodRawShape>(shape: S) => new ZodObject(shape),
  record: recordBuilder,
  union: <const Options extends readonly [ZodTypeAny, ...ZodTypeAny[]]>(options: Options) =>
    new ZodUnion(options),
  discriminatedUnion: <
    Discriminator extends string,
    const Options extends readonly [ZodObject<any>, ...ZodObject<any>[]],
  >(
    discriminator: Discriminator,
    options: Options,
  ) => new ZodDiscriminatedUnion(discriminator, options),
  coerce: {
    number: () => new ZodNumber([], true),
    string: () => new ZodString([], true),
    boolean: () => new ZodBoolean(true),
  },
  // Zod v4 top-level string format helpers
  uuid: (message?: string) => new ZodString().uuid(message),
  email: (message?: string) => new ZodString().email(message),
  url: (message?: string) => new ZodString().url(message),
  iso: {
    datetime: (opts?: { offset?: boolean; message?: string }) => new ZodString().datetime(opts),
    date: (message?: string) =>
      new ZodString().regex(/^\d{4}-\d{2}-\d{2}$/, message ?? "Invalid ISO 8601 date"),
  },
  toJSONSchema,
} as const;

export namespace z {
  export type infer<T extends ZodTypeAny> = T["_output"];
  export type output<T extends ZodTypeAny> = T["_output"];
  export type input<T extends ZodTypeAny> = T["_input"];
  export type ZodTypeAnyAlias = ZodTypeAny;
}
