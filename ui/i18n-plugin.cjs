/**
 * Marks the interface's English text for translation while building, so the pages stay written in plain English.
 *   <p>{n} models</p>            -> tx("{0} models", [n])
 *   placeholder="Search"        -> t("Search")
 *   {label}, title={x.title}    -> v(label)     (translated only if it is one of the app's own texts)
 * Anything without a translation shows the English. `npm run i18n:missing` lists what is left to translate.
 */
const ATTRS = new Set(["title", "label", "description", "placeholder", "aria-label", "hint", "alt"]);
const PROPS = new Set(["title", "label", "description", "hint", "text", "sub", "why", "todo", "blurb", "needs", "caveat", "verify", "group"]);
const CODE = new Set(["code", "pre", "kbd", "CodeBlock", "style"]);
const WORDS = /[A-Za-z]{2}/;

module.exports = function i18n({ types: t }, options = {}) {
  const found = options.found ?? (() => {});
  const key = (s) => {
    const k = s.replace(/\s+/g, " ").trim();
    if (WORDS.test(k)) found(k);
    return k;
  };

  const elementName = (el) => (el?.openingElement?.name?.type === "JSXIdentifier" ? el.openingElement.name.name : "");

  return {
    name: "ai-routes-i18n",
    visitor: {
      Program: {
        enter(program, state) {
          const file = (state.filename ?? "").replace(/\\/g, "/");
          if (!/\/src\//.test(file) || /\/src\/(i18n|components\/ui)\//.test(file)) return;
          const used = {};
          const call = (fn, args) => {
            used[fn] ??= program.scope.generateUidIdentifier(fn);
            return t.callExpression(t.cloneNode(used[fn]), args);
          };

          /** A template literal with words in it becomes one message with numbered gaps. */
          const template = (node) => {
            const text = node.quasis.map((q, i) => (i ? `{${i - 1}}` : "") + (q.value.cooked ?? "")).join("");
            if (!WORDS.test(node.quasis.map((q) => q.value.cooked).join(" "))) return null;
            found(text.replace(/\s+/g, " ").trim());
            return call("tx", [t.stringLiteral(text), t.arrayExpression(node.expressions)]);
          };
          /** Inside an expression that ends up on screen: remember its texts and translate its templates. */
          const inside = (path) => {
            path.traverse({
              JSXElement: (p) => p.skip(),
              StringLiteral: (p) => {
                if (/\s|^[A-Z]/.test(p.node.value) && !p.parentPath.isBinaryExpression() && !p.parentPath.isCallExpression()) key(p.node.value);
              },
              TemplateLiteral: (p) => {
                const made = template(p.node);
                if (made) {
                  p.replaceWith(made);
                }
              },
            });
          };

          const children = (path) => {
            if (CODE.has(elementName(path.node))) return;
            const list = t.react.buildChildren(path.node); // applies JSX's own whitespace rules
            const isText = (n) => t.isStringLiteral(n);
            if (!list.some((n) => isText(n) && WORDS.test(n.value))) return;
            // the sentence runs from the first piece of text to the last, with anything between as a numbered gap
            const first = list.findIndex((n) => isText(n) && WORDS.test(n.value));
            let last = list.length - 1;
            while (!(isText(list[last]) && WORDS.test(list[last].value))) last--;
            const unwrap = (n) => (t.isCallExpression(n) && n.callee.name === used.v?.name ? n.arguments[0] : n); // already wrapped by the time its parent is visited
            const plural = (n) => t.isConditionalExpression(unwrap(n)) && [unwrap(n).consequent, unwrap(n).alternate].every((b) => t.isStringLiteral(b) && /^(|s|es)$/.test(b.value));
            while (list[last + 1] && plural(list[last + 1])) last++;
            const values = [];
            let message = "";
            for (const n of list.slice(first, last + 1)) message += isText(n) ? n.value : `{${values.push(n) - 1}}`;
            found(message.replace(/\s+/g, " ").trim());
            const whole = values.length ? call("tx", [t.stringLiteral(message), t.arrayExpression(values)]) : call("t", [t.stringLiteral(message)]);
            const wrap = (n) => (t.isJSXElement(n) || t.isJSXFragment(n) ? n : t.jsxExpressionContainer(n));
            path.node.children = [...list.slice(0, first).map(wrap), t.jsxExpressionContainer(whole), ...list.slice(last + 1).map(wrap)];
          };

          program.traverse({
            JSXElement: { exit: children },
            JSXFragment: { exit: children },
            JSXAttribute(path) {
              const name = path.node.name.name;
              const value = path.node.value;
              if (!ATTRS.has(name) || !value) return;
              if (t.isStringLiteral(value)) {
                if (WORDS.test(value.value)) path.node.value = t.jsxExpressionContainer(call("t", [t.stringLiteral(key(value.value))]));
              } else if (t.isJSXExpressionContainer(value) && !t.isJSXElement(value.expression)) {
                inside(path.get("value"));
                if (!t.isCallExpression(value.expression)) value.expression = call("v", [value.expression]);
              }
            },
            JSXExpressionContainer(path) {
              if (!path.parentPath.isJSXElement() && !path.parentPath.isJSXFragment()) return;
              if (CODE.has(elementName(path.parentPath.node))) return path.skip();
              const e = path.node.expression;
              if (t.isJSXEmptyExpression(e)) return;
              inside(path);
              const now = path.node.expression;
              if (t.isIdentifier(now, { name: "children" })) return;
              if (t.isIdentifier(now) || t.isMemberExpression(now) || t.isOptionalMemberExpression(now) || t.isConditionalExpression(now) || t.isStringLiteral(now)) path.node.expression = call("v", [now]);
            },
            ObjectProperty(path) {
              if (path.parentPath.isObjectPattern() || !PROPS.has(path.node.key.name)) return;
              const value = path.get("value");
              if (value.isStringLiteral()) key(value.node.value);
              else if (value.isTemplateLiteral()) {
                const made = template(value.node);
                if (made) value.replaceWith(made);
              } else if (value.isConditionalExpression()) inside(path);
            },
            CallExpression(path) {
              const c = path.node.callee;
              if (!t.isMemberExpression(c) || c.object.name !== "toast") return;
              const [arg] = path.get("arguments");
              if (!arg) return;
              if (arg.isStringLiteral()) arg.replaceWith(call("t", [t.stringLiteral(key(arg.node.value))]));
              else if (arg.isTemplateLiteral()) {
                const made = template(arg.node);
                if (made) arg.replaceWith(made);
              } else if (arg.isConditionalExpression()) {
                inside(path);
                path.get("arguments")[0].replaceWith(call("v", [path.node.arguments[0]]));
              }
            },
          });

          for (const [fn, id] of Object.entries(used)) {
            program.unshiftContainer("body", t.importDeclaration([t.importSpecifier(id, t.identifier(fn))], t.stringLiteral("@/i18n")));
          }
        },
      },
    },
  };
};
