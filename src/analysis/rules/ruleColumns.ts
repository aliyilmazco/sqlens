import {
  ColumnRef, GroupItem, SQL_KEYWORDS, SelectList, SqlBlock, SqlToken, SqlView, TableRef, columnRefs, findClause,
  identName, isWord, normalizeToken, tableRefs, topLevel,
} from "./ruleSql";

/** What a statement's conditions and GROUP BY say about single columns. */

export interface ColumnName {
  qualifier: string | null;
  name: string;
}

/** The plain column reference (col, t.col, `t`.`col`) that fills [start, end), or null. */
export function simpleRef(tokens: SqlToken[], start: number, end: number): ColumnName | null {
  const isName = (t: SqlToken | undefined): boolean =>
    !!t && (t.kind === "ident" || (t.kind === "word" && !SQL_KEYWORDS.has(t.upper) && !t.text.startsWith("@")));
  if (end - start === 1 && isName(tokens[start])) {
    return { qualifier: null, name: identName(tokens[start]) };
  }
  if (end - start === 3 && isName(tokens[start]) && tokens[start + 1].kind === "dot" && isName(tokens[start + 2])) {
    return { qualifier: identName(tokens[start]), name: identName(tokens[start + 2]) };
  }
  return null;
}

/** `column = ...` */
export interface Equality {
  column: ColumnName;
  /** The column on the other side, when that is all there is. */
  other: ColumnName | null;
  /** The other side has the same value for every row. */
  isConstant: boolean;
}

/** The equalities that hold for every row the condition in [start, end) lets through. */
export function equalities(view: SqlView, start: number, end: number): Equality[] {
  const { tokens } = view;
  const found: Equality[] = [];
  const pending: Array<[number, number]> = [[start, end]];
  while (pending.length > 0) {
    const [from, to] = pending.pop()!;
    const top = topLevel(tokens, from, to);
    if (top.some((i) => isWord(tokens[i], "OR", "XOR") || tokens[i].text === "||")) {
      continue;
    }
    const limits = [from - 1, ...top.filter((i) => isWord(tokens[i], "AND") || tokens[i].text === "&&"), to];
    for (let k = 1; k < limits.length; k++) {
      const [s, e] = [limits[k - 1] + 1, limits[k]];
      if (tokens[s]?.kind === "open" && tokens[s].match === e - 1) {
        pending.push([s + 1, e - 1]);
        continue;
      }
      const operators = topLevel(tokens, s, e).filter((i) => tokens[i].kind === "op" && tokens[i].text === "=");
      if (operators.length !== 1) {
        continue;
      }
      const at = operators[0];
      const [left, right] = [simpleRef(tokens, s, at), simpleRef(tokens, at + 1, e)];
      const add = (column: ColumnName | null, other: ColumnName | null, from: number, to: number): void => {
        if (column && to > from) {
          found.push({ column, other, isConstant: columnRefs(view, from, to).length === 0 });
        }
      };
      add(left, right, at + 1, e);
      add(right, left, s, at);
    }
  }
  return found;
}

/** Columns that usually identify a single row, whatever the table. */
const UNIQUE_COLUMN_RE = new RegExp([
  "^(?:id|pk|key|code|email|user_?name|user_(?:login|email)|login|handle|domain|hostname|(?:option|setting|config)_(?:name|key))$",
  "^(?:.+_)?(?:uuid|guid|token|hash|slug|sku|isbn|ean|gtin|upc|barcode|iban|vin)$",
  "^(?:access|activation|api|auth|cache|license|public|reset|secret|session)_key$",
  "^(?:activation|coupon|invitation|invite|product|promo|referral|short|tracking|verification|voucher)_code$",
  "^(?:invoice|order|serial|tracking)_(?:no|nr|num|number)$",
].join("|"));

/** `user_id` in `users`, `wp_users` or `user`: the table's own key by the usual naming. */
function isOwnId(column: string, table: string | null): boolean {
  const base = /^(.+)_id$/.exec(column)?.[1];
  return !!base && !!table
    && [base, `${base}s`, `${base}es`, base.replace(/y$/, "ies")].some((name) => table === name || table.endsWith(`_${name}`));
}

function isPrimaryKey(column: string, table: string | null): boolean {
  return /^(?:id|uuid|guid|pk)$/.test(column) || isOwnId(column, table);
}

function tablesOf(view: SqlView, block: SqlBlock): TableRef[] {
  const from = findClause(block, "FROM");
  return from ? tableRefs(view, from.start, from.end).refs : [];
}

/** WHERE key = value (AND ...): at most one row, or one row per joined row. */
export function isKeyLookup(view: SqlView, block: SqlBlock): boolean {
  const where = findClause(block, "WHERE");
  if (!where) {
    return false;
  }
  const names = new Set(equalities(view, where.start, where.end).filter((e) => e.isConstant).map((e) => e.column.name));
  const tables = tablesOf(view, block);
  return [...names].some((name) => UNIQUE_COLUMN_RE.test(name) || tables.some((t) => isOwnId(name, t.name)))
    // Two foreign keys: the row of a link table.
    || [...names].filter((name) => name.endsWith("_id")).length > 1;
}

const MAX_ROUNDS = 20;

/** What has a single value in each group of a query with GROUP BY. */
export class GroupedColumns {
  /** Columns with a single value: name → tables. */
  private readonly columns = new Map<string, Set<string | null>>();
  /** Tables with a single row in each group, because their key has a single value. */
  private readonly rows = new Set<string | null>();
  /** Grouped expressions by their first token. */
  private readonly expressions = new Map<string, Array<[number, number]>>();
  /** Positions of the SELECT items that GROUP BY names by alias or number. */
  private readonly items = new Set<number>();
  private readonly tables: TableRef[];
  private readonly shared: ReadonlySet<string>;

  constructor(private readonly view: SqlView, block: SqlBlock, list: SelectList, groups: readonly GroupItem[]) {
    const { tokens } = view;
    const from = findClause(block, "FROM");
    const refs = from ? tableRefs(view, from.start, from.end) : null;
    this.tables = refs?.refs ?? [];
    this.shared = refs?.usingColumns ?? new Set();

    for (const { start, end } of groups) {
      if (end - start === 1 && tokens[start].kind === "number") {
        this.addItem(list, parseInt(tokens[start].text, 10) - 1);
        continue;
      }
      this.add(start, end);
      const ref = simpleRef(tokens, start, end);
      if (ref && !ref.qualifier) {
        list.items.forEach((item, index) => {
          if (item.alias === ref.name) {
            this.addItem(list, index);
          }
        });
      }
    }
    this.followEqualities(block);
  }

  /** Columns of a SELECT item that can have several values in a group. */
  freeColumns(list: SelectList, index: number): ColumnRef[] {
    const { start, exprEnd } = list.items[index];
    if (this.items.has(index)) {
      return [];
    }
    const grouped = this.groupedRanges(start, exprEnd);
    return columnRefs(this.view, start, exprEnd)
      .filter((ref) => !this.isFixed(ref) && !grouped.some(([from, to]) => ref.first >= from && ref.last < to));
  }

  private addItem(list: SelectList, index: number): void {
    const item = list.items[index];
    if (item) {
      this.items.add(index);
      this.add(item.start, item.exprEnd);
    }
  }

  private add(start: number, end: number): void {
    const ref = simpleRef(this.view.tokens, start, end);
    if (ref) {
      this.fix(ref);
      return;
    }
    const first = normalizeToken(this.view.tokens[start]);
    this.expressions.set(first, [...(this.expressions.get(first) ?? []), [start, end]]);
  }

  /** Name of the table a qualifier stands for; with a single table every name is the same. */
  private tableOf(qualifier: string | null): string | null {
    return this.tables.length === 1 ? null : qualifier;
  }

  private fix({ qualifier, name }: ColumnName): void {
    const table = this.tableOf(qualifier);
    this.columns.set(name, (this.columns.get(name) ?? new Set()).add(table));
    for (const ref of this.tables) {
      const id = this.tableOf(ref.alias ?? ref.name);
      const isIn = table === null ? id === null || this.shared.has(name) : table === id || table === ref.name;
      if (isIn && isPrimaryKey(name, ref.name)) {
        this.rows.add(id);
      }
    }
    if (table === null && name === "id") {
      this.rows.add(null);
    }
  }

  private isFixed({ qualifier, name }: ColumnName): boolean {
    const table = this.tableOf(qualifier);
    const tables = this.columns.get(name);
    return this.rows.has(table) || (!!tables && (table === null || tables.has(table) || tables.has(null)));
  }

  /** A column that equals a constant or a column with a single value has a single value too. */
  private followEqualities(block: SqlBlock): void {
    const links: Array<[ColumnName, ColumnName]> = [];
    const where = findClause(block, "WHERE");
    const required = new Set<string | null>();
    for (const { column, other, isConstant } of where ? equalities(this.view, where.start, where.end) : []) {
      required.add(column.qualifier);
      if (isConstant) {
        this.fix(column);
      } else if (other) {
        links.push([other, column]);
      }
    }
    this.tables.forEach((ref, index) => {
      const isOwn = ({ qualifier }: ColumnName): boolean => !!qualifier && (qualifier === ref.alias || qualifier === ref.name);
      // LEFT JOIN: rows without a match have NULL there, whatever the other side is.
      const isLeft = ref.join === "LEFT" && !required.has(ref.alias ?? ref.name);
      const holds = (to: ColumnName): boolean => isLeft ? isOwn(to) : ref.join === "RIGHT" ? !isOwn(to) : ref.join !== "FULL";
      const equal = ref.on ? equalities(this.view, ...ref.on).flatMap(({ column, other }) => (other ? [[other, column]] : [])) : [];
      for (const name of ref.using ?? []) {
        const own = { qualifier: ref.alias ?? ref.name, name };
        for (const { alias, name: table } of this.tables.slice(0, index)) {
          equal.push([{ qualifier: alias ?? table, name }, own], [own, { qualifier: alias ?? table, name }]);
        }
      }
      links.push(...equal.filter(([, to]) => holds(to)).map(([from, to]): [ColumnName, ColumnName] => [from, to]));
    });
    for (let round = 0, before = -1; round < MAX_ROUNDS && before !== this.size; round++) {
      before = this.size;
      for (const [from, to] of links) {
        if (this.isFixed(from) && !this.isFixed(to)) {
          this.fix(to);
        }
      }
    }
  }

  private get size(): number {
    return this.rows.size + [...this.columns.values()].reduce((sum, tables) => sum + tables.size, 0);
  }

  /** Where [start, end) contains a grouped expression as a whole. */
  private groupedRanges(start: number, end: number): Array<[number, number]> {
    const { tokens } = this.view;
    const found: Array<[number, number]> = [];
    const isOperand = (t: SqlToken | undefined): boolean => t?.kind === "op" || t?.kind === "dot" || t?.kind === "open";
    for (let i = start; i < end; i++) {
      for (const [from, to] of this.expressions.get(normalizeToken(tokens[i])) ?? []) {
        const last = i + to - from;
        if (last > end || !this.isSameText(i, from, to - from)) {
          continue;
        }
        // "a + b" is no part of "2 * a + b", but a call is one wherever it stands.
        const isCall = tokens[from + 1]?.kind === "open" && tokens[from + 1].match === to - 1;
        const before = i > start ? tokens[i - 1] : undefined;
        const isWhole = isCall
          ? before?.kind !== "dot"
          : (before === undefined || before.kind === "open" || !isOperand(before)) && !(last < end && isOperand(tokens[last]));
        if (isWhole) {
          found.push([i, last]);
        }
      }
    }
    return found;
  }

  private isSameText(a: number, b: number, length: number): boolean {
    const { tokens } = this.view;
    for (let k = 0; k < length; k++) {
      if (normalizeToken(tokens[a + k]) !== normalizeToken(tokens[b + k])) {
        return false;
      }
    }
    return true;
  }
}
