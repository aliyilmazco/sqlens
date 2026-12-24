import { SQLCall } from "../phpAst";
import { AntiPattern, RuleChecker } from "./ruleTypes";
import { GroupedColumns, isKeyLookup, simpleRef } from "./ruleColumns";
import {
  SQL_KEYWORDS, SqlBlock, SqlToken, SqlView, allBlocks, assignmentOperators, columnRefs, findClause, forEachOwned,
  groupByItems, hasAggregate, hasClause, hasSubquery, hasSuperAggregate, identName, isWord, limitInfo, selectList,
  sqlView, stringContent, tableRefs, topLevel, AGGREGATE_FUNCTIONS, SelectItem,
} from "./ruleSql";

export interface NullComparison {
  /** Offsets in the SQL string of the operator .. NULL span. */
  start: number;
  end: number;
  operator: string;
  /** IS NULL / IS NOT NULL for = / != / <> with NULL on the right; null otherwise. */
  replacement: string | null;
}

const NULL_CMP_OPS = new Set(["=", "!=", "<>", "<", ">", "<=", ">="]);

/**
 * Comparisons with NULL ("col = NULL", "col <> NULL", "col >= NULL", "NULL = col")
 * outside comments and string literals. Assignments (UPDATE ... SET col = NULL,
 * ON DUPLICATE KEY UPDATE col = NULL, SET @v = NULL) are not comparisons.
 */
export function findNullComparisons(sql: string): NullComparison[] {
  const view = sqlView(sql);
  const { tokens } = view;
  const out: NullComparison[] = [];
  let assignments: Set<number> | null = null;
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t.kind !== "word" || t.upper !== "NULL") {
      continue;
    }
    const prev = tokens[i - 1];
    const next = tokens[i + 1];
    let opIdx = -1;
    if (prev && prev.kind === "op" && NULL_CMP_OPS.has(prev.text)) {
      opIdx = i - 1;
    } else if (next && next.kind === "op" && NULL_CMP_OPS.has(next.text)) {
      opIdx = i + 1;
    }
    if (opIdx === -1) {
      continue;
    }
    const op = tokens[opIdx].text;
    if (op === "=") {
      assignments = assignments ?? assignmentOperators(view);
      if (assignments.has(opIdx)) {
        continue;
      }
    }
    const rightSide = opIdx === i - 1;
    out.push({
      start: rightSide ? tokens[opIdx].start : t.start,
      end: rightSide ? t.end : tokens[opIdx].end,
      operator: op,
      replacement: rightSide && op === "=" ? "IS NULL" : rightSide && (op === "!=" || op === "<>") ? "IS NOT NULL" : null,
    });
  }
  return out;
}

export class CorrectnessRuleChecker implements RuleChecker {
  category = "correctness" as const;

  private static readonly DATE_ONLY_RE = /^\d{4}-\d{2}-\d{2}$/;
  /** Column names that typically exist in several joined tables. */
  private static readonly COMMON_COLUMNS = new Set(["id", "name", "status", "type", "created_at", "updated_at", "email", "user_id"]);

  check(sqlCall: SQLCall): AntiPattern[] {
    const view = sqlView(sqlCall.sql);
    const blocks = allBlocks(view);
    const patterns: AntiPattern[] = [];

    patterns.push(...this.checkNullComparison(sqlCall));
    patterns.push(...this.checkBetweenDatetime(sqlCall, view));
    patterns.push(...this.checkCountColumnSemantics(sqlCall, view));
    patterns.push(...this.checkHavingNoGroupBy(sqlCall, view, blocks));
    patterns.push(...this.checkLimitNoOrderBy(sqlCall, view, blocks));
    patterns.push(...this.checkNotInNullable(sqlCall, view));
    patterns.push(...this.checkRedundantDistinct(sqlCall, view, blocks));
    patterns.push(...this.checkAmbiguousColumn(sqlCall, view, blocks));
    patterns.push(...this.checkCaseNoElse(sqlCall, view));
    patterns.push(...this.checkGroupByNonAggregated(sqlCall, view, blocks));
    patterns.push(...this.checkMixedAndOrPrecedence(sqlCall, view, blocks));

    return patterns;
  }

  private base(sqlCall: SQLCall): Pick<AntiPattern, "category" | "line" | "column"> {
    return { category: "correctness", line: sqlCall.line, column: sqlCall.column };
  }

  // -------------------------------------------------------------------------

  private checkNullComparison(sqlCall: SQLCall): AntiPattern[] {
    const found = findNullComparisons(sqlCall.sql)[0];
    if (!found) { return []; }
    const op = found.operator;
    const isEquality = op === "=" || op === "!=" || op === "<>";
    return [{
      type: "NULL_COMPARISON",
      ...this.base(sqlCall),
      severity: "error",
      message: isEquality
        ? `Use IS NULL or IS NOT NULL instead of ${op} NULL. Comparing with NULL using ${op} is never true (the result is NULL).`
        : `Comparing with NULL using ${op} is never true (the result is NULL), so no rows match.`,
      suggestion: isEquality
        ? "Replace = NULL with IS NULL, != NULL / <> NULL with IS NOT NULL"
        : `Use IS NULL / IS NOT NULL, or compare COALESCE(column, default) ${op} value`,
    }];
  }

  private checkBetweenDatetime(sqlCall: SQLCall, view: SqlView): AntiPattern[] {
    const { tokens } = view;
    const isDate = (t: SqlToken | undefined): boolean =>
      !!t && t.kind === "string" && CorrectnessRuleChecker.DATE_ONLY_RE.test(stringContent(t));
    for (let i = 0; i < tokens.length; i++) {
      if (isWord(tokens[i], "BETWEEN") && isDate(tokens[i + 1]) && isWord(tokens[i + 2], "AND") && isDate(tokens[i + 3])
        && !this.isDateOperand(view, isWord(tokens[i - 1], "NOT") ? i - 2 : i - 1)) {
        return [{
          type: "BETWEEN_DATETIME",
          ...this.base(sqlCall),
          severity: "info",
          message: "BETWEEN with date values may miss records. '2024-01-31' means '2024-01-31 00:00:00', excluding the rest of that day.",
          suggestion: "Use >= '2024-01-01' AND < '2024-02-01' for inclusive date ranges",
        }];
      }
    }
    return [];
  }

  /** DATE(x), CAST(x AS DATE), CONVERT(date, x) or x::date ending at `end`: no time of day is left to miss. */
  private isDateOperand(view: SqlView, end: number): boolean {
    const { tokens } = view;
    const last = tokens[end];
    if (isWord(last, "DATE")) {
      return tokens[end - 1]?.text === "::";
    }
    if (last?.kind !== "close" || last.match < 0) {
      return false;
    }
    const fn = tokens[last.match - 1];
    return isWord(fn, "DATE")
      || (isWord(fn, "CAST") && isWord(tokens[end - 1], "DATE") && isWord(tokens[end - 2], "AS"))
      || (isWord(fn, "CONVERT") && isWord(tokens[last.match + 1], "DATE"));
  }

  /** Names of the tables an outer join of the block can fill with NULLs. */
  private outerJoinedNames(view: SqlView, block: SqlBlock): Set<string> {
    const from = findClause(block, "FROM");
    const names = new Set<string>();
    if (!from) {
      return names;
    }
    const { refs } = tableRefs(view, from.start, from.end);
    // RIGHT and FULL joins fill everything before them.
    const lastRight = refs.map(r => r.join === "RIGHT" || r.join === "FULL").lastIndexOf(true);
    refs.forEach((ref, i) => {
      const name = ref.alias ?? ref.name;
      if (name && (i < lastRight || ref.join === "LEFT" || ref.join === "FULL")) {
        names.add(name);
      }
    });
    return names;
  }

  private checkCountColumnSemantics(sqlCall: SQLCall, view: SqlView): AntiPattern[] {
    const { tokens } = view;
    const outerJoined = new Map<SqlBlock, Set<string>>();
    const nullable = (at: number, name: string): boolean => {
      const block = view.scopes[view.scopeOf[at]]?.blocks.find(b => b.start <= at && at < b.end);
      if (!block) {
        return false;
      }
      const names = outerJoined.get(block) ?? this.outerJoinedNames(view, block);
      outerJoined.set(block, names);
      return names.has(name);
    };
    for (let i = 0; i < tokens.length; i++) {
      if (!isWord(tokens[i], "COUNT") || tokens[i + 1]?.kind !== "open") {
        continue;
      }
      const close = tokens[i + 1].match;
      const first = tokens[i + 2];
      if (!first || i + 2 >= close) {
        continue;
      }
      // Only a plain column reference: COUNT(col) / COUNT(t.col). Not *, 1, DISTINCT, expressions.
      let simple = first.kind === "ident" || (first.kind === "word" && !SQL_KEYWORDS.has(first.upper) && !first.text.startsWith("@"));
      for (let k = i + 3; simple && k < close; k += 2) {
        simple = tokens[k].kind === "dot" && (tokens[k + 1]?.kind === "word" || tokens[k + 1]?.kind === "ident") && k + 1 < close;
      }
      if (!simple) {
        continue;
      }
      // COUNT(o.id) on the nullable side of an outer join counts matches; COUNT(*) would not.
      if (close - i >= 5 && nullable(i, identName(tokens[close - 3]))) {
        continue;
      }
      return [{
        type: "COUNT_COLUMN_SEMANTICS",
        ...this.base(sqlCall),
        severity: "info",
        message: "COUNT(column) silently excludes NULL values. If you want to count all rows, use COUNT(*).",
        suggestion: "Use COUNT(*) for total row count, COUNT(column) only when NULL exclusion is intentional",
      }];
    }
    return [];
  }

  private checkHavingNoGroupBy(sqlCall: SQLCall, view: SqlView, blocks: SqlBlock[]): AntiPattern[] {
    for (const block of blocks) {
      const having = findClause(block, "HAVING");
      if (!having || hasClause(block, "GROUP BY")) {
        continue;
      }
      // HAVING COUNT(*) > 5 without GROUP BY filters the single whole-table group: valid SQL.
      if (hasAggregate(view, having.start, having.end)) {
        continue;
      }
      const list = selectList(view, block);
      const aliasItems = new Map<string, boolean>();
      for (const item of list?.items ?? []) {
        if (item.alias) {
          aliasItems.set(item.alias, hasAggregate(view, item.start, item.exprEnd));
        }
      }
      const refs = columnRefs(view, having.start, having.end).filter(r => !r.qualifier && aliasItems.has(r.name));
      if (refs.some(r => aliasItems.get(r.name))) {
        continue;
      }
      if (refs.length > 0) {
        return [{
          type: "HAVING_NO_GROUP_BY",
          ...this.base(sqlCall),
          severity: "info",
          message: "HAVING without GROUP BY filters on a SELECT alias. This is a MySQL extension: it is not portable and the filter is applied after all rows are read.",
          suggestion: "Keep it if you rely on MySQL alias filtering; for portability wrap the query in a derived table and filter in the outer WHERE",
        }];
      }
      return [{
        type: "HAVING_NO_GROUP_BY",
        ...this.base(sqlCall),
        severity: "warning",
        message: "HAVING without GROUP BY or aggregates treats the entire result set as a single group. Use WHERE instead.",
        suggestion: "Replace HAVING with WHERE when there is no GROUP BY clause and no aggregate in the condition",
      }];
    }
    return [];
  }

  private checkLimitNoOrderBy(sqlCall: SQLCall, view: SqlView, blocks: SqlBlock[]): AntiPattern[] {
    for (const block of blocks) {
      if (!findClause(block, "SELECT") || !findClause(block, "LIMIT") || hasClause(block, "ORDER BY")) {
        continue;
      }
      // LIMIT in INSERT ... SELECT / UPDATE / DELETE statements is not reported.
      if (view.scopes[block.scope].kind === "statement" && block.verb !== "SELECT") {
        continue;
      }
      const info = limitInfo(view, block);
      if (this.returnsAtMostOneRow(view, block)) {
        continue;
      }
      if (info?.count === 1 && (this.isConstantSelect(view, block) || isKeyLookup(view, block))) {
        continue;
      }
      return [{
        type: "LIMIT_NO_ORDER_BY",
        ...this.base(sqlCall),
        severity: "info",
        message: "LIMIT without ORDER BY returns non-deterministic results. Different executions may return different rows.",
        suggestion: "Add ORDER BY to ensure consistent, predictable results",
      }];
    }
    return [];
  }

  /** Aggregate-only SELECT without GROUP BY: exactly one row. */
  private returnsAtMostOneRow(view: SqlView, block: SqlBlock): boolean {
    if (hasClause(block, "GROUP BY")) {
      return false;
    }
    const list = selectList(view, block);
    return !!list && list.items.length > 0 && list.items.every(item => hasAggregate(view, item.start, item.exprEnd));
  }

  /** SELECT 1 ... LIMIT 1: an existence probe. */
  private isConstantSelect(view: SqlView, block: SqlBlock): boolean {
    const list = selectList(view, block);
    return !!list && list.items.length > 0
      && list.items.every(item => !item.star && columnRefs(view, item.start, item.exprEnd).length === 0);
  }

  private checkNotInNullable(sqlCall: SQLCall, view: SqlView): AntiPattern[] {
    const { tokens } = view;
    for (let i = 0; i + 2 < tokens.length; i++) {
      // Only NOT IN (subquery): literal lists cannot contain an unexpected NULL.
      if (isWord(tokens[i], "NOT") && isWord(tokens[i + 1], "IN") && view.subqueryAt[i + 2] !== -1
        && !this.excludesNulls(view, view.subqueryAt[i + 2])) {
        return [{
          type: "NOT_IN_NULLABLE",
          ...this.base(sqlCall),
          severity: "info",
          message: "NOT IN with a subquery returns no rows at all if the subquery returns a NULL value.",
          suggestion: "Use NOT EXISTS instead, or ensure the subquery cannot return NULLs (WHERE col IS NOT NULL)",
        }];
      }
    }
    return [];
  }

  /** Does every branch of the subquery filter its one column with IS NOT NULL? */
  private excludesNulls(view: SqlView, scope: number): boolean {
    const { tokens } = view;
    return view.scopes[scope].blocks.every(block => {
      const list = selectList(view, block);
      const item = list && list.items.length === 1 ? list.items[0] : null;
      const column = item && simpleRef(tokens, item.start, item.exprEnd);
      const where = findClause(block, "WHERE");
      if (!column || !where) {
        return false;
      }
      const top = topLevel(tokens, where.start, where.end);
      return !top.some(i => isWord(tokens[i], "OR"))
        && top.some(i => isWord(tokens[i], "IS") && isWord(tokens[i + 1], "NOT") && isWord(tokens[i + 2], "NULL")
          && !!tokens[i - 1] && identName(tokens[i - 1]) === column.name
          && (tokens[i - 2]?.kind !== "dot" || !column.qualifier || identName(tokens[i - 3]) === column.qualifier));
    });
  }

  private checkRedundantDistinct(sqlCall: SQLCall, view: SqlView, blocks: SqlBlock[]): AntiPattern[] {
    const { tokens } = view;
    for (const block of blocks) {
      const list = selectList(view, block);
      if (!list || !list.distinct) {
        continue;
      }
      const groups = groupByItems(view, block);
      // ROLLUP and friends add rows with NULL keys that can repeat real ones.
      if (!groups || groups.length === 0 || hasSuperAggregate(view, block)) {
        continue;
      }
      const norms = new Set(list.items.map(i => i.norm));
      const aliases = new Set<string>();
      /** Selected column name to its qualifiers (null: written without one). */
      const columns = new Map<string, Set<string | null>>();
      let star = false;
      const starQualifiers = new Set<string>();
      for (const item of list.items) {
        const ref = simpleRef(tokens, item.start, item.exprEnd);
        if (ref) {
          columns.set(ref.name, (columns.get(ref.name) ?? new Set()).add(ref.qualifier));
        }
        if (item.alias && !this.usesName(tokens, item, item.alias)) {
          aliases.add(item.alias);
        }
        if (item.star && item.exprEnd - item.start === 1) {
          star = true;
        } else if (item.star) {
          starQualifiers.add(identName(tokens[item.start]));
        }
      }
      // DISTINCT is redundant only when every GROUP BY expression is in the output:
      // then each output row is already unique.
      const allGroupsSelected = groups.every(g => {
        if (star || norms.has(g.norm)) {
          return true;
        }
        const first = tokens[g.start];
        if (g.end - g.start === 1 && first.kind === "number") {
          const pos = parseInt(first.text, 10);
          return pos >= 1 && pos <= list.items.length;
        }
        const ref = simpleRef(tokens, g.start, g.end);
        if (!ref) {
          return false;
        }
        const selected = columns.get(ref.name);
        if (!ref.qualifier) {
          return !!selected || aliases.has(ref.name) || starQualifiers.size > 0;
        }
        return starQualifiers.has(ref.qualifier) || !!selected?.has(ref.qualifier) || !!selected?.has(null);
      });
      if (!allGroupsSelected) {
        continue;
      }
      return [{
        type: "REDUNDANT_DISTINCT",
        ...this.base(sqlCall),
        severity: "info",
        message: "DISTINCT with GROUP BY is redundant. Every GROUP BY expression is selected, so rows are already unique.",
        suggestion: "Remove DISTINCT when GROUP BY already ensures uniqueness",
      }];
    }
    return [];
  }

  /** Does the item's expression read a column called `name` (so the alias `name` means something else)? */
  private usesName(tokens: SqlToken[], item: SelectItem, name: string): boolean {
    for (let i = item.start; i < item.exprEnd; i++) {
      const t = tokens[i];
      if ((t.kind === "word" || t.kind === "ident") && tokens[i + 1]?.kind !== "open" && identName(t) === name) {
        return true;
      }
    }
    return false;
  }

  private checkAmbiguousColumn(sqlCall: SQLCall, view: SqlView, blocks: SqlBlock[]): AntiPattern[] {
    const { tokens } = view;
    for (const block of blocks) {
      const from = findClause(block, "FROM");
      const list = selectList(view, block);
      if (!from || !list) {
        continue;
      }
      const refs = tableRefs(view, from.start, from.end);
      if (refs.refs.length < 2 || refs.natural) {
        continue;
      }
      const outputNames = new Set<string>();
      for (const item of list.items) {
        if (item.alias) {
          outputNames.add(item.alias);
        }
        const ref = simpleRef(tokens, item.start, item.exprEnd);
        if (ref) {
          outputNames.add(ref.name);
        }
      }
      const isAmbiguous = (start: number, end: number, allowOutputNames: boolean): string | null => {
        for (const r of columnRefs(view, start, end)) {
          if (r.qualifier || !CorrectnessRuleChecker.COMMON_COLUMNS.has(r.name) || refs.usingColumns.has(r.name)) {
            continue;
          }
          if (allowOutputNames && outputNames.has(r.name)) {
            continue;
          }
          return r.name;
        }
        return null;
      };

      let found: string | null = null;
      for (const item of list.items) {
        found = found ?? isAmbiguous(item.start, item.exprEnd, false);
      }
      for (const [s, e] of refs.onRanges) {
        found = found ?? isAmbiguous(s, e, false);
      }
      const where = findClause(block, "WHERE");
      if (where) {
        found = found ?? isAmbiguous(where.start, where.end, false);
      }
      for (const name of ["GROUP BY", "HAVING", "ORDER BY"]) {
        const clause = findClause(block, name);
        if (clause) {
          found = found ?? isAmbiguous(clause.start, clause.end, true);
        }
      }
      if (!found) {
        continue;
      }
      return [{
        type: "AMBIGUOUS_COLUMN",
        ...this.base(sqlCall),
        severity: "info",
        message: `Unqualified column '${found}' in a multi-table query may be ambiguous.`,
        suggestion: "Prefix columns with table name or alias: table.column",
      }];
    }
    return [];
  }

  private checkCaseNoElse(sqlCall: SQLCall, view: SqlView): AntiPattern[] {
    const stack: Array<{ depth: number; hasElse: boolean; aggregated: boolean }> = [];
    /** For each open "(": is it an aggregate's argument list, or inside a CASE that is one? */
    const parens: boolean[] = [];
    for (let i = 0; i < view.tokens.length; i++) {
      const t = view.tokens[i];
      if (t.kind === "open") {
        const fn = view.tokens[i - 1];
        const current = stack[stack.length - 1];
        parens.push((fn?.kind === "word" && AGGREGATE_FUNCTIONS.has(fn.upper))
          || (!!current?.aggregated && current.depth === t.depth && isWord(fn, "THEN", "ELSE")));
        continue;
      }
      if (t.kind === "close") {
        parens.pop();
        continue;
      }
      if (t.kind !== "word") {
        continue;
      }
      if (t.upper === "CASE") {
        // A NULL from a CASE inside an aggregate is simply not counted or added.
        stack.push({ depth: t.depth, hasElse: false, aggregated: parens[parens.length - 1] === true });
        continue;
      }
      const top = stack[stack.length - 1];
      if (!top || top.depth !== t.depth) {
        continue;
      }
      if (t.upper === "ELSE") {
        top.hasElse = true;
      } else if (t.upper === "END") {
        stack.pop();
        // COUNT(CASE ... THEN 1 END): an ELSE would change the result.
        if (!top.hasElse && !top.aggregated) {
          return [{
            type: "CASE_NO_ELSE",
            ...this.base(sqlCall),
            severity: "info",
            message: "CASE expression without ELSE clause returns NULL for unmatched conditions.",
            suggestion: "Add an ELSE clause to handle unmatched conditions explicitly",
          }];
        }
      }
    }
    return [];
  }

  private checkGroupByNonAggregated(sqlCall: SQLCall, view: SqlView, blocks: SqlBlock[]): AntiPattern[] {
    for (const block of blocks) {
      const groups = groupByItems(view, block);
      if (!groups || groups.length === 0) {
        continue;
      }
      const list = selectList(view, block);
      if (!list) {
        continue;
      }

      const grouped = new GroupedColumns(view, block, list, groups);
      const groupNorms = new Set(groups.map(g => g.norm));
      const offenders: string[] = [];
      list.items.forEach((item, idx) => {
        if (item.star || groupNorms.has(item.norm)
          || hasSubquery(view, item.start, item.exprEnd) || hasAggregate(view, item.start, item.exprEnd)) {
          return;
        }
        const free = grouped.freeColumns(list, idx)[0];
        if (free) {
          offenders.push(free.qualifier ? `${free.qualifier}.${free.name}` : free.name);
        }
      });
      if (offenders.length === 0) {
        continue;
      }
      return [{
        type: "GROUP_BY_NON_AGGREGATED",
        ...this.base(sqlCall),
        severity: "warning",
        message: `Non-aggregated column(s) in SELECT not in GROUP BY: ${offenders.slice(0, 3).join(", ")}. Results may be non-deterministic (and fail with ONLY_FULL_GROUP_BY).`,
        suggestion: "Add all non-aggregated columns to GROUP BY or wrap them in an aggregate function",
      }];
    }
    return [];
  }

  private checkMixedAndOrPrecedence(sqlCall: SQLCall, view: SqlView, blocks: SqlBlock[]): AntiPattern[] {
    const regions: Array<[number, number]> = [];
    for (const block of blocks) {
      for (const name of ["WHERE", "HAVING"]) {
        const clause = findClause(block, name);
        if (clause) {
          regions.push([clause.start, clause.end]);
        }
      }
      for (const name of ["FROM", "UPDATE"]) {
        const clause = findClause(block, name);
        if (clause) {
          for (const range of tableRefs(view, clause.start, clause.end).onRanges) {
            regions.push(range);
          }
        }
      }
    }
    for (const [s, e] of regions) {
      if (this.hasMixedAndOr(view, s, e)) {
        return [{
          type: "MIXED_AND_OR_PRECEDENCE",
          ...this.base(sqlCall),
          severity: "warning",
          message: "Mixed AND/OR without parentheses. AND has higher precedence than OR, which may cause unexpected results.",
          suggestion: "Add parentheses to clarify precedence: WHERE (a OR b) AND c",
        }];
      }
    }
    return [];
  }

  /** AND and OR at the same nesting level (BETWEEN x AND y does not count as AND). */
  private hasMixedAndOr(view: SqlView, start: number, end: number): boolean {
    const { tokens } = view;
    type Frame = { and: boolean; or: boolean; between: number; isCase: boolean };
    const fresh = (isCase: boolean): Frame => ({ and: false, or: false, between: 0, isCase });
    const frames: Frame[] = [fresh(false)];
    let mixed = false;
    forEachOwned(view, start, end, (i) => {
      if (mixed) {
        return;
      }
      const t = tokens[i];
      const top = frames[frames.length - 1];
      if (t.kind === "open") {
        if (view.subqueryAt[i] === -1) {
          frames.push(fresh(false));
        }
        return;
      }
      if (t.kind === "close") {
        if (frames.length > 1 && !top.isCase) {
          frames.pop();
        }
        return;
      }
      if (t.kind !== "word") {
        return;
      }
      switch (t.upper) {
        case "CASE":
          frames.push(fresh(true));
          return;
        case "WHEN":
        case "THEN":
        case "ELSE":
          if (top.isCase) {
            frames[frames.length - 1] = fresh(true);
          }
          return;
        case "END":
          if (top.isCase && frames.length > 1) {
            frames.pop();
          }
          return;
        case "BETWEEN":
          top.between++;
          return;
        case "AND":
          if (top.between > 0) {
            top.between--;
          } else {
            top.and = true;
          }
          break;
        case "OR":
          top.or = true;
          break;
        default:
          return;
      }
      if (top.and && top.or) {
        mixed = true;
      }
    });
    return mixed;
  }
}
