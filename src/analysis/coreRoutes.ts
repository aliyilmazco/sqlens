/**
 * Routes of web frameworks: `/user/{id}` hands a part of the URL to the code
 * behind it, as a parameter (Laravel, Symfony, Silex, Slim 2) or as an element of
 * an array (Slim).
 */

import { callArguments, CalleeInfo, className, describeCallee, isLiteral, isPublic, lastSegment, typeNames } from "./coreAst";
import { FlowRisk } from "./coreValue";

/** Parts of the URL by name, with the regular expression each has to match (null: anything). */
export type RouteParts = ReadonlyMap<string, string | null>;

const ROUTE_METHODS = new Set(["get", "post", "put", "patch", "delete", "options", "any", "map", "match", "route"]);

/** Longer texts are not routes. */
const MAX_ROUTE_LENGTH = 500;

/** `{id}`, `{id?}`, `{id:\d+}`, `{id<\d+>?1}`, `/:id`, `/@id` */
const PART_RE = /\{!?(\w+)(?::((?:[^{}]|\{[^{}]*\})*)|<((?:[^<>]|<[^<>]*>)*)>)?(?:\?[^{}]*)?\}|\/[:@](\w+)/g;

/** Constraints that Laravel has methods for. */
const CONSTRAINTS: ReadonlyMap<string, string> = new Map([
  ["wherenumber", "[0-9]+"],
  ["wherealpha", "[a-zA-Z]+"],
  ["wherealphanumeric", "[a-zA-Z0-9]+"],
  ["whereuuid", "[a-fA-F0-9-]+"],
  ["whereulid", "[a-zA-Z0-9]+"],
  ["wherein", "[a-z]+"],
]);

function partsOf(route: string): Map<string, string | null> {
  const parts = new Map<string, string | null>();
  for (const [, name, pattern, requirement, marked] of route.length > MAX_ROUTE_LENGTH ? [] : route.matchAll(PART_RE)) {
    parts.set(name ?? marked, pattern ?? requirement ?? null);
  }
  return parts;
}

/** Texts written in an expression: a literal, or the ones in an array. */
function textsIn(node: any): string[] {
  if (node?.kind === "array") {
    return (node.items ?? []).flatMap((item: any) => textsIn(item?.kind === "entry" ? item.value : item));
  }
  return node?.kind === "string" ? [String(node.value)] : [];
}

/** `['id' => '\d+']` */
function patternsIn(node: any): Array<[string, string]> {
  return (node?.kind === "array" ? node.items ?? [] : [])
    .filter((item: any) => item?.kind === "entry" && item.key?.kind === "string" && item.value?.kind === "string")
    .map((item: any): [string, string] => [String(item.key.value), String(item.value.value)]);
}

/** Parts of the URL that `$app->get('/user/{id}', ...)` passes to its handler, or null when the call is something else. */
export function routeOfCall(callee: CalleeInfo, args: readonly any[]): RouteParts | null {
  if (!ROUTE_METHODS.has(callee.lower) || callee.kind === "function") {
    return null;
  }
  const routes = args.flatMap((arg) => (arg?.kind === "string" ? textsIn(arg) : [])).map(partsOf);
  return routes.length > 0 ? new Map(routes.flatMap((parts) => [...parts])) : null;
}

/** `Route::get(...)` of Laravel passes every parameter of its handler that is not an object from the URL. */
export function isLaravelRoute({ kind, className, receiver }: CalleeInfo): boolean {
  let owner = kind === "static" ? className : "";
  for (let node = receiver; !owner && node?.kind === "call"; node = describeCallee(node).receiver) {
    owner = describeCallee(node).className;
  }
  return owner === "Route";
}

/** Constraints in a call after a route: `->where('id', '\d+')`, `->whereNumber('id')`. */
export function constraintsOf(callee: CalleeInfo, args: readonly any[]): Array<[string, string]> {
  if (callee.lower === "where") {
    const [name, pattern] = args;
    return isLiteral(name) && pattern?.kind === "string" ? [[String(name.value), String(pattern.value)]] : patternsIn(name);
  }
  const pattern = CONSTRAINTS.get(callee.lower);
  return pattern === undefined ? [] : textsIn(args[0]).map((name) => [name, pattern]);
}

/** Parts of the URL that `#[Route('/user/{id}')]` on these declarations (a method, its class) passes to the method. */
export function routeOfAttributes(...declarations: readonly any[]): RouteParts {
  const parts = new Map<string, string | null>();
  const required: Array<[string, string]> = [];
  for (const attribute of declarations.flatMap((node) => node?.attrGroups ?? []).flatMap((group: any) => group?.attrs ?? [])) {
    if (lastSegment(String(attribute?.name ?? "")) !== "Route") {
      continue;
    }
    callArguments({ arguments: attribute.args }).forEach((value, i) => {
      const name = attribute.args[i]?.kind === "namedargument" ? attribute.args[i].name : i === 0 ? "path" : "";
      if (name === "path") {
        textsIn(value).forEach((route) => partsOf(route).forEach((pattern, part) => parts.set(part, pattern)));
      } else if (name === "requirements") {
        required.push(...patternsIn(value));
      }
    });
  }
  for (const [name, pattern] of required) {
    if (parts.has(name)) {
      parts.set(name, pattern);
    }
  }
  return parts;
}

/** Classes named controllers whose public methods the router does not call: the ones of PrestaShop and the REST API of WordPress. */
const OTHER_CONTROLLER_RE = /^(?:module)?(?:admin|front)controller(?:core)?$|_rest_/i;

/** Parameters of helpers in a controller that hold code of the application. */
const CODE_NAME_RE = /^(?:sql|query|stmt|statement|table|table_?name|where|columns|fields)$/i;

export function isController(owner: any): boolean {
  const base = lastSegment(String(owner?.extends?.name ?? ""));
  return !OTHER_CONTROLLER_RE.test(base) && (/controller$/i.test(base) || (Boolean(owner?.name) && /controller$/.test(className(owner))));
}

/**
 * How likely a parameter of a controller method is a part of the URL, or null when it is not. Yii, Zend, CakePHP and
 * CodeIgniter 3 pass them to all actions; with others that depends on routes in another file.
 */
export function actionRisk(method: any, owner: any, name: string): FlowRisk | null {
  const own = String(method.name?.name ?? method.name);
  if (!isController(owner) || method.isStatic || !isPublic(method) || (own.startsWith("_") && own !== "__invoke")) {
    return null;
  }
  if (/^action[A-Z]|[a-z\d]Action$/.test(own) || /^(?:App|CI_|MY_)Controller$/.test(lastSegment(String(owner.extends?.name ?? "")))) {
    return "HIGH";
  }
  return CODE_NAME_RE.test(name) ? null : "MEDIUM";
}

/** What `#[MapQueryParameter(filter: ..., options: ...)]` of Symfony, which fills a parameter from the query string, says about it. */
export function queryAttribute(param: any): { filter: any; options: any } | null {
  const attributes: any[] = (param?.attrGroups ?? []).flatMap((group: any) => group?.attrs ?? []);
  const found = attributes.find((attribute) => /^MapQuery(?:Parameter|String)$/.test(lastSegment(String(attribute?.name ?? ""))));
  const named = (name: string): any => found.args?.find((arg: any) => arg?.kind === "namedargument" && arg.name === name)?.value;
  return found ? { filter: named("filter"), options: named("options") } : null;
}

/** The declaration has the attribute `#[Name]`, with any namespace. */
export function hasAttribute(declaration: any, name: string): boolean {
  const attributes: any[] = (declaration?.attrGroups ?? []).flatMap((group: any) => group?.attrs ?? []);
  return attributes.some((attribute) => lastSegment(String(attribute?.name ?? "")) === name);
}

/** The parameter takes text: it has no type, or one that a part of a URL fits. */
export function takesText(param: any): boolean {
  return typeNames(param?.type).every((type) => type === "string" || type === "null" || type === "mixed");
}
