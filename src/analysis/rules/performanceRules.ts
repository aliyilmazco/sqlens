import { SQLCall } from "../phpAst";
import { AntiPattern, RuleChecker } from "./ruleTypes";
import {
  LARGE_OFFSET_THRESHOLD, SPRINTF_RE, SqlBlock, SqlView, allBlocks, blockAliases, columnRefs, findClause, forEachOwned,
  hasClause, identName, isWord, limitInfo, maxOffset, orderByRandomCalls, replaceableUnions, selectList, sqlView,
  starUsage, statementBlocks, stringContent, tableRefs,
} from "./ruleSql";
import { callContext, calledName, maskPhp, resultUsage } from "./rulePhp";

export class PerformanceRuleChecker implements RuleChecker {
  category = "performance" as const;

  // Functions that hide a column from its index when they wrap it in a predicate.
  private static readonly FUNCTION_ON_COL_NAMES = new Set([
    "DATE", "YEAR", "MONTH", "DAY", "HOUR", "MINUTE", "SECOND",
    "LOWER", "UPPER", "SUBSTRING", "SUBSTR", "TRIM", "LTRIM", "RTRIM",
    "CAST", "CONVERT", "COALESCE", "IFNULL", "ISNULL", "NVL",
    "LENGTH", "CHAR_LENGTH", "CONCAT",
  ]);

  private static readonly TIME_FUNCTIONS = new Set(["NOW", "SYSDATE", "CURDATE", "CURTIME", "UNIX_TIMESTAMP"]);
  private static readonly TIME_KEYWORDS = new Set(["CURRENT_TIMESTAMP", "CURRENT_DATE", "CURRENT_TIME", "LOCALTIME", "LOCALTIMESTAMP"]);

  check(sqlCall: SQLCall): AntiPattern[] {
    const view = sqlView(sqlCall.sql);
    const blocks = allBlocks(view);
    const patterns: AntiPattern[] = [];

    patterns.push(...this.checkSelectStar(sqlCall, view));
    patterns.push(...this.checkOrderByRand(sqlCall, view));
    patterns.push(...this.checkLeadingWildcard(sqlCall, view));
    patterns.push(...this.checkFunctionOnColumn(sqlCall, view, blocks));
    patterns.push(...this.checkLargeOffset(sqlCall, view));
    patterns.push(...this.checkNPlusOne(sqlCall, view));
    patterns.push(...this.checkCommaJoins(sqlCall, view, blocks));
    patterns.push(...this.checkUnionVsUnionAll(sqlCall, view));
    patterns.push(...this.checkCountForExists(sqlCall, view));
    patterns.push(...this.checkOrExplosion(sqlCall, view));
    patterns.push(...this.checkCorrelatedSubquery(sqlCall, view));

    // Results that the ezSQL cache keeps for too long
    if (sqlCall.framework === "ezsql") {
      patterns.push(...this.checkEzSQLCacheBypass(sqlCall, view));
    }

    return patterns;
  }

  private base(sqlCall: SQLCall): Pick<AntiPattern, "category" | "line" | "column"> {
    return { category: "performance", line: sqlCall.line, column: sqlCall.column };
  }

  /**
   * SELECT * in the outer query. A star that only appears inside subqueries is
   * reported by SUGGEST_EXPLICIT_COLUMNS instead (never both for one query).
   */
  private checkSelectStar(sqlCall: SQLCall, view: SqlView): AntiPattern[] {
    const usage = starUsage(view);
    if (!usage.outer) { return []; }
    return [{
      type: "SELECT_STAR",
      ...this.base(sqlCall),
      severity: "warning",
      message: "Avoid SELECT * in production code. Specify column names explicitly for better performance and clarity.",
      suggestion: usage.inner
        ? "Replace * with specific column names (in the outer query and in its subqueries)"
        : "Replace * with specific column names",
    }];
  }

  private checkOrderByRand(sqlCall: SQLCall, view: SqlView): AntiPattern[] {
    const calls = orderByRandomCalls(view);
    if (calls.length === 0) { return []; }
    const fn = view.tokens[calls[0]].upper;
    const ezsql = sqlCall.framework === "ezsql";
    return [{
      type: "ORDER_BY_RAND",
      ...this.base(sqlCall),
      severity: "warning",
      message: `ORDER BY ${fn}() forces a full table scan and sort. Very slow on large tables.`
        + (ezsql ? " With the ezSQL query cache on, the same rows come back until the cache expires." : ""),
      suggestion: "Use application-level randomization or a random ID approach",
    }];
  }

  private checkLeadingWildcard(sqlCall: SQLCall, view: SqlView): AntiPattern[] {
    const { tokens } = view;
    for (let i = 0; i < tokens.length; i++) {
      if (!isWord(tokens[i], "LIKE", "ILIKE")) {
        continue;
      }
      let next = i + 1;
      if (isWord(tokens[next], "BINARY")) {
        next++;
      }
      const t = tokens[next];
      if (!t) {
        continue;
      }
      let pattern = "";
      if (t.kind === "string") {
        pattern = stringContent(t);
      } else if (isWord(t, "CONCAT") && tokens[next + 1]?.kind === "open" && tokens[next + 2]?.kind === "string") {
        pattern = stringContent(tokens[next + 2]);
      }
      // In prepare() / sprintf() formats a leading "%s" is where the value goes, not a wildcard.
      const isFormat = sqlCall.usesSprintfInterpolation || sqlCall.method === "prepare";
      if (!pattern.startsWith("%") || (isFormat && SPRINTF_RE.test(pattern))) {
        continue;
      }
      return [{
        type: "LEADING_WILDCARD",
        ...this.base(sqlCall),
        severity: "warning",
        message: "LIKE pattern with leading wildcard (%) prevents index usage. Causes full table scan.",
        suggestion: "Consider full-text search or reverse index for prefix-independent searches",
      }];
    }
    return [];
  }

  /** WHERE and JOIN ... ON predicate ranges of all blocks. */
  private predicateRanges(view: SqlView, blocks: SqlBlock[]): Array<[number, number]> {
    const ranges: Array<[number, number]> = [];
    for (const block of blocks) {
      const where = findClause(block, "WHERE");
      if (where) {
        ranges.push([where.start, where.end]);
      }
      for (const name of ["FROM", "UPDATE"]) {
        const clause = findClause(block, name);
        if (clause) {
          for (const range of tableRefs(view, clause.start, clause.end).onRanges) {
            ranges.push(range);
          }
        }
      }
    }
    return ranges;
  }

  private checkFunctionOnColumn(sqlCall: SQLCall, view: SqlView, blocks: SqlBlock[]): AntiPattern[] {
    const { tokens } = view;
    for (const [s, e] of this.predicateRanges(view, blocks)) {
      // Column references of the range, sorted by position; a function call wraps a
      // column when one of them starts inside its argument list.
      const refStarts = columnRefs(view, s, e).map(r => r.first);
      if (refStarts.length === 0) {
        continue;
      }
      let funcName: string | null = null;
      forEachOwned(view, s, e, (i) => {
        if (funcName) {
          return;
        }
        const t = tokens[i];
        const open = tokens[i + 1];
        if (t.kind !== "word" || !PerformanceRuleChecker.FUNCTION_ON_COL_NAMES.has(t.upper) || !open || open.kind !== "open") {
          return;
        }
        if (this.containsAny(refStarts, i + 2, open.match)) {
          funcName = t.upper;
        }
      });
      if (funcName) {
        return [{
          type: "FUNCTION_ON_COLUMN",
          ...this.base(sqlCall),
          severity: "warning",
          message: `${funcName}() applied to a column in a WHERE/JOIN condition prevents index usage.`,
          suggestion: `Restructure the query to avoid applying ${funcName}() on the column. Use range conditions instead`,
        }];
      }
    }
    return [];
  }

  /** Is there a value v in sorted `values` with start <= v < end? */
  private containsAny(values: number[], start: number, end: number): boolean {
    let lo = 0;
    let hi = values.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (values[mid] < start) {
        lo = mid + 1;
      } else {
        hi = mid;
      }
    }
    return lo < values.length && values[lo] < end;
  }

  /**
   * OFFSET >= LARGE_OFFSET_THRESHOLD (OFFSET n, or MySQL LIMIT n, m). Smaller
   * offsets from KEYSET_HINT_THRESHOLD get SUGGEST_KEYSET_PAGINATION instead.
   */
  private checkLargeOffset(sqlCall: SQLCall, view: SqlView): AntiPattern[] {
    const offset = maxOffset(view);
    if (offset < LARGE_OFFSET_THRESHOLD) { return []; }

    return [{
      type: "LARGE_OFFSET",
      ...this.base(sqlCall),
      severity: "warning",
      message: `Large OFFSET (${offset}) forces the database to scan and discard rows. Degrades with table size.`,
      suggestion: "Use keyset pagination: WHERE id > :last_seen_id ORDER BY id LIMIT n (constant cost for every page)",
    }];
  }

  private checkNPlusOne(sqlCall: SQLCall, view: SqlView): AntiPattern[] {
    if (!sqlCall.enclosingLoop) { return []; }
    if (this.isForeachSource(sqlCall) || this.isChunkedWrite(sqlCall, view)) { return []; }
    return [{
      type: "N_PLUS_ONE",
      ...this.base(sqlCall),
      severity: "warning",
      message: `SQL query inside a ${sqlCall.loopType || "loop"}. This is an N+1 query pattern causing excessive database round-trips.`,
      suggestion: "Batch the query: fetch all needed data in one query before the loop, or use JOINs",
    }];
  }

  /**
   * do { DELETE ... LIMIT 1000 } while (...): the loop splits one big write into
   * small ones, so the round-trips are the point.
   */
  private isChunkedWrite(sqlCall: SQLCall, view: SqlView): boolean {
    const block = statementBlocks(view)[0];
    if (sqlCall.loopType !== "do" || !block || (block.verb !== "DELETE" && block.verb !== "UPDATE")) {
      return false;
    }
    const limit = limitInfo(view, block);
    return !!limit && limit.count !== 1;
  }

  /**
   * foreach ($pdo->query("...") as $row): the query is the loop's source and runs
   * once. Recognised only when the call sits in the foreach header and no outer
   * loop is visible above it.
   */
  private isForeachSource(sqlCall: SQLCall): boolean {
    if (sqlCall.loopType !== "foreach" || !sqlCall.method) {
      return false;
    }
    const ctx = callContext(sqlCall);
    if (!ctx.line) {
      return false;
    }
    const line = maskPhp(ctx.line, false);
    const bare = maskPhp(ctx.line, true);
    const head = /\bforeach\s*\(/i.exec(bare);
    if (!head) {
      return false;
    }
    const asRe = /\bas\b/gi;
    asRe.lastIndex = head.index + head[0].length;
    const asMatch = asRe.exec(bare);
    if (!asMatch) {
      return false;
    }
    const iterable = line.slice(head.index + head[0].length, asMatch.index);
    const method = calledName(sqlCall);
    const callRe = new RegExp(`(?:->|::|\\b)${method}\\s*\\(`, "g");
    if (!new RegExp(`(?:->|::|\\b)${method}\\s*\\(`).test(iterable)) {
      return false;
    }
    const callsOnLine = (bare.match(callRe) || []).length;
    const snippet = sqlCall.sql.trim().slice(0, 16);
    if (callsOnLine > 1 && !(snippet && iterable.includes(snippet))) {
      return false;
    }
    return !/\b(?:foreach|for|while)\s*\(|\bdo\s*\{/i.test(maskPhp(ctx.before, true));
  }

  /** CARTESIAN_JOIN (comma join without WHERE) and OLD_STYLE_JOIN (comma join with WHERE). */
  private checkCommaJoins(sqlCall: SQLCall, view: SqlView, blocks: SqlBlock[]): AntiPattern[] {
    for (const block of blocks) {
      const from = findClause(block, "FROM");
      if (!from) {
        continue;
      }
      const refs = tableRefs(view, from.start, from.end);
      if (refs.commaJoins === 0) {
        continue;
      }
      if (!hasClause(block, "WHERE")) {
        return [{
          type: "CARTESIAN_JOIN",
          ...this.base(sqlCall),
          severity: "warning",
          message: "Multiple tables in FROM without JOIN condition creates a Cartesian product (every row x every row).",
          suggestion: "Add a JOIN condition or use explicit JOIN syntax",
        }];
      }
      return [{
        type: "OLD_STYLE_JOIN",
        ...this.base(sqlCall),
        severity: "info",
        message: "Old-style comma join syntax (FROM a, b WHERE ...). Harder to read and maintain.",
        suggestion: "Use explicit JOIN syntax: FROM a INNER JOIN b ON a.id = b.a_id",
      }];
    }
    return [];
  }

  private checkUnionVsUnionAll(sqlCall: SQLCall, view: SqlView): AntiPattern[] {
    if (replaceableUnions(view).length === 0) { return []; }
    return [{
      type: "UNION_VS_UNION_ALL",
      ...this.base(sqlCall),
      severity: "info",
      message: "UNION removes duplicates (expensive sort). If duplicates are impossible or acceptable, use UNION ALL.",
      suggestion: "Replace UNION with UNION ALL if duplicate removal is not needed",
    }];
  }

  private checkCountForExists(sqlCall: SQLCall, view: SqlView): AntiPattern[] {
    const { tokens } = view;
    const countOnly = statementBlocks(view).some(block => {
      if (block.verb !== "SELECT" || hasClause(block, "GROUP BY")) {
        return false;
      }
      const list = selectList(view, block);
      const item = list && list.items.length === 1 ? list.items[0] : null;
      if (!item || !isWord(tokens[item.start], "COUNT") || tokens[item.start + 1]?.kind !== "open") {
        return false;
      }
      const close = tokens[item.start + 1].match;
      const inner = close - (item.start + 2);
      const arg = tokens[item.start + 2];
      return close === item.exprEnd - 1
        && (inner === 0 || (inner === 1 && ((arg.kind === "op" && arg.text === "*") || (arg.kind === "number" && arg.text === "1"))));
    });
    if (!countOnly) { return []; }

    // Existence check: the PHP code compares this query's result with 0 / 1.
    if (!resultUsage(sqlCall).comparedWithZeroOrOne) { return []; }

    return [{
      type: "COUNT_FOR_EXISTS",
      ...this.base(sqlCall),
      severity: "info",
      message: "Using COUNT(*) for existence check is slower than EXISTS. COUNT scans all matching rows.",
      suggestion: "Use SELECT EXISTS(SELECT 1 FROM ... WHERE ...) or LIMIT 1 instead",
    }];
  }

  private checkOrExplosion(sqlCall: SQLCall, view: SqlView): AntiPattern[] {
    const { tokens } = view;
    let count = 0;
    for (let i = 0; i < tokens.length; i++) {
      // INSERT OR IGNORE / CREATE OR REPLACE are not boolean ORs.
      if (isWord(tokens[i], "OR") && !isWord(tokens[i + 1], "REPLACE", "IGNORE", "ABORT", "FAIL", "ROLLBACK")) {
        count++;
      }
    }
    if (count < 3) { return []; }
    return [{
      type: "OR_EXPLOSION",
      ...this.base(sqlCall),
      severity: "warning",
      message: `Too many OR clauses (${count}). Can cause poor query plans and full table scans.`,
      suggestion: "Use IN clause or UNION instead of multiple OR conditions",
    }];
  }

  /**
   * A subquery that references a table / alias defined only in an enclosing
   * query ("o.user_id = u.id" where u belongs to the outer FROM).
   */
  private checkCorrelatedSubquery(sqlCall: SQLCall, view: SqlView): AntiPattern[] {
    const { tokens, scopes } = view;
    const aliasCache = new Map<number, Set<string>>();
    const aliasesOf = (id: number): Set<string> => {
      let names = aliasCache.get(id);
      if (!names) {
        names = new Set();
        for (const block of scopes[id].blocks) {
          for (const n of blockAliases(view, block)) {
            names.add(n);
          }
        }
        aliasCache.set(id, names);
      }
      return names;
    };

    let severity: "warning" | "info" | null = null;
    for (const scope of scopes) {
      // A LATERAL subquery reads the outer row by design.
      if (scope.kind !== "subquery" || severity === "warning" || isWord(scope.prev ?? undefined, "LATERAL")) {
        continue;
      }
      const local = aliasesOf(scope.id);
      const tableNameTokens = new Set<number>();
      for (const block of scope.blocks) {
        const from = findClause(block, "FROM");
        if (from) {
          for (const i of tableRefs(view, from.start, from.end).nameTokens) {
            tableNameTokens.add(i);
          }
        }
      }

      let correlated = false;
      for (let i = scope.start; i < scope.end && !correlated; i++) {
        const t = tokens[i];
        if (t.kind === "open" && view.subqueryAt[i] !== -1) {
          i = Math.min(t.match, scope.end);
          continue;
        }
        if (t.kind !== "dot") {
          continue;
        }
        const q = tokens[i - 1];
        const col = tokens[i + 1];
        if (!q || !col || tableNameTokens.has(i - 1) || tableNameTokens.has(i + 1)) {
          continue;
        }
        if ((q.kind !== "word" && q.kind !== "ident") || (col.kind !== "word" && col.kind !== "ident")) {
          continue;
        }
        const after = tokens[i + 2];
        if (after && (after.kind === "dot" || after.kind === "open")) {
          continue;
        }
        const qualifier = identName(q);
        if (local.has(qualifier)) {
          continue;
        }
        for (let p = scope.parent, hops = 0; p !== -1 && hops < 32; p = scopes[p].parent, hops++) {
          if (aliasesOf(p).has(qualifier)) {
            correlated = true;
            break;
          }
        }
      }
      if (correlated) {
        // EXISTS / IN subqueries are usually executed as semi-joins by modern optimizers.
        severity = isWord(scope.prev ?? undefined, "EXISTS", "IN") ? (severity ?? "info") : "warning";
      }
    }
    if (!severity) { return []; }

    return [{
      type: "CORRELATED_SUBQUERY",
      ...this.base(sqlCall),
      severity,
      message: severity === "warning"
        ? "Correlated subquery detected. Executes once per row of the outer query."
        : "Correlated EXISTS/IN subquery detected. Usually optimized as a semi-join, but may run once per outer row on older databases.",
      suggestion: "Rewrite as a JOIN or use a derived table for better performance (check EXPLAIN)",
    }];
  }

  /**
   * The ezSQL cache finds rows by the text of the query, so it keeps the result
   * of RAND() and NOW(). RAND() used as ORDER BY RAND() is already reported by
   * ORDER_BY_RAND (with a cache note).
   */
  private checkEzSQLCacheBypass(sqlCall: SQLCall, view: SqlView): AntiPattern[] {
    const { tokens } = view;
    const orderByRandom = new Set(orderByRandomCalls(view));
    let rand: string | null = null;
    let time: string | null = null;
    for (let i = 0; i < tokens.length; i++) {
      const t = tokens[i];
      if (t.kind !== "word") {
        continue;
      }
      const call = tokens[i + 1]?.kind === "open";
      if (call && (t.upper === "RAND" || t.upper === "RANDOM") && !orderByRandom.has(i)) {
        rand = rand ?? `${t.upper}()`;
      } else if (call && PerformanceRuleChecker.TIME_FUNCTIONS.has(t.upper)
        && (t.upper !== "UNIX_TIMESTAMP" || tokens[i + 2]?.kind === "close")) {
        time = time ?? `${t.upper}()`;
      } else if (PerformanceRuleChecker.TIME_KEYWORDS.has(t.upper)) {
        time = time ?? t.upper;
      }
    }
    if (!rand && !time) { return []; }

    const causes = [rand, time].filter((c): c is string => !!c).join(" and ");
    return [{
      type: "EZSQL_CACHE_BYPASS",
      ...this.base(sqlCall),
      severity: rand ? "warning" : "info",
      message: `With the ezSQL query cache on, the result of ${causes} is stored with the rows and repeated until the cache expires.`,
      suggestion: rand
        ? "Pick random values in PHP, or turn the cache off for this query ($db->cache_queries = false)"
        : "Bind the time from PHP, rounded to what the page needs, or turn the cache off for this query ($db->cache_queries = false)",
    }];
  }
}
