"""SEO and agent-readiness for the InferencePort docs, with no extra dependencies.

For every page this adds a meta description, Open Graph / Twitter tags and
JSON-LD. After an HTML build it also writes:

* ``<page>.md``     a Markdown copy of each page
* ``llms.txt``      an index of the Markdown pages (https://llmstxt.org)
* ``llms-full.txt`` every page in one file
* ``sitemap.xml`` and ``robots.txt``

Read the Docs serves ``llms.txt`` and ``robots.txt`` from the root of the
docs domain when they are in the default version's HTML output.
"""

from __future__ import annotations

import json
import posixpath
import re
from html import escape
from pathlib import Path
from urllib.parse import urljoin
from xml.sax.saxutils import escape as xml_escape

from docutils import nodes
from sphinx import addnodes

SKIP_PAGES = {"search", "genindex"}
NOINDEX_META = re.compile(r"\borphan\b")


# ── Markdown ────────────────────────────────────────────────────────────────

class Markdown:
    """Small doctree to Markdown writer covering the constructs these docs use."""

    def __init__(self, base_url: str, docname: str):
        self.base_url = base_url
        self.page_url = urljoin(base_url, docname + ".html")

    def url(self, uri: str) -> str:
        if re.match(r"^[a-z][a-z0-9+.-]*:", uri):
            return uri
        absolute = urljoin(self.page_url, uri)
        if absolute.startswith(self.base_url):
            absolute = re.sub(r"\.html(?=#|$)", ".md", absolute.split("#")[0])
        return absolute

    # Inline content -------------------------------------------------------

    def inline(self, node: nodes.Node) -> str:
        if isinstance(node, nodes.Text):
            return re.sub(r"\s*\n\s*", " ", node.astext())
        if isinstance(node, (nodes.system_message, nodes.comment, addnodes.index)):
            return ""
        if isinstance(node, nodes.literal):
            return f"`{node.astext()}`"
        inner = "".join(self.inline(child) for child in node.children)
        if isinstance(node, nodes.strong):
            return f"**{inner}**"
        if isinstance(node, nodes.emphasis):
            return f"*{inner}*"
        if isinstance(node, nodes.reference):
            if "headerlink" in node.get("classes", []):
                return ""
            uri = node.get("refuri") or ("#" + node["refid"] if node.get("refid") else "")
            if not uri or uri.startswith("#") or not inner:
                return inner
            return f"[{inner}]({self.url(uri)})"
        if isinstance(node, nodes.image):
            return node.get("alt", "")
        return inner

    # Block content --------------------------------------------------------

    def blocks(self, node: nodes.Node, level: int) -> list[str]:
        out: list[str] = []
        for child in node.children:
            out.extend(self.block(child, level))
        return out

    def block(self, node: nodes.Node, level: int) -> list[str]:
        if isinstance(node, (nodes.comment, nodes.system_message, nodes.target,
                             nodes.substitution_definition, addnodes.index, nodes.meta)):
            return []
        if isinstance(node, addnodes.toctree):
            return []
        if isinstance(node, nodes.section):
            return self.blocks(node, level + 1)
        if isinstance(node, nodes.title):
            return ["#" * max(level, 1) + " " + self.inline(node).strip()]
        if isinstance(node, nodes.rubric):
            return ["#" * (level + 1) + " " + self.inline(node).strip()]
        if isinstance(node, nodes.paragraph):
            return [self.inline(node).strip()]
        if isinstance(node, nodes.literal_block):
            language = node.get("language", "")
            if language in ("default", "none"):
                language = ""
            return [f"```{language}\n{node.astext().rstrip()}\n```"]
        if isinstance(node, (nodes.bullet_list, nodes.enumerated_list)):
            items = []
            for index, item in enumerate(node.children, start=node.get("start", 1)):
                marker = f"{index}. " if isinstance(node, nodes.enumerated_list) else "- "
                body = "\n\n".join(self.blocks(item, level)) or ""
                pad = " " * len(marker)
                items.append(marker + body.replace("\n", "\n" + pad).rstrip())
            return ["\n".join(items)] if items else []
        if isinstance(node, nodes.definition_list):
            out = []
            for item in node.children:
                term = next((self.inline(c) for c in item.children if isinstance(c, nodes.term)), "")
                definition = [b for c in item.children if isinstance(c, nodes.definition)
                              for b in self.blocks(c, level)]
                out.append(f"**{term.strip()}**")
                out.extend(definition)
            return out
        if isinstance(node, nodes.field_list):
            rows = []
            for field in node.children:
                name, body = field.children[0], field.children[1]
                rows.append(f"- {self.inline(name)}: {' '.join(self.blocks(body, level))}")
            return ["\n".join(rows)]
        if isinstance(node, nodes.table):
            return self.table(node, level)
        if isinstance(node, nodes.Admonition):
            title = node.__class__.__name__.capitalize()
            body = list(node.children)
            if body and isinstance(body[0], nodes.title):
                title = body.pop(0).astext()
            content = "\n\n".join(b for c in body for b in self.block(c, level))
            return ["> " + f"**{title}:** {content}".replace("\n", "\n> ")]
        if isinstance(node, nodes.block_quote):
            content = "\n\n".join(self.blocks(node, level))
            return ["> " + content.replace("\n", "\n> ")]
        if isinstance(node, nodes.image):
            return []
        if isinstance(node, (nodes.Inline, nodes.Text)):
            return [self.inline(node)]
        return self.blocks(node, level)

    def table(self, node: nodes.table, level: int) -> list[str]:
        rows: list[list[str]] = []
        header_rows = 0
        for group in node.findall(nodes.row):
            cells = []
            for entry in group.children:
                text = " ".join(self.blocks(entry, level)).replace("\n", " ").replace("|", "\\|")
                cells.append(text)
            rows.append(cells)
            if isinstance(group.parent, nodes.thead):
                header_rows += 1
        if not rows:
            return []
        width = max(len(r) for r in rows)
        rows = [r + [""] * (width - len(r)) for r in rows]
        if not header_rows:
            rows.insert(0, [""] * width)
        lines = ["| " + " | ".join(rows[0]) + " |", "|" + " --- |" * width]
        lines += ["| " + " | ".join(r) + " |" for r in rows[1:]]
        return ["\n".join(lines)]


# ── Page metadata ───────────────────────────────────────────────────────────

def description_of(doctree: nodes.document) -> str:
    """The ``.. meta:: :description:`` value, or else the first real paragraph."""
    for meta in doctree.findall(nodes.meta):
        if meta.get("name") == "description" and meta.get("content"):
            return meta["content"]
    for paragraph in doctree.findall(nodes.paragraph):
        text = " ".join(paragraph.astext().split())
        if len(text) >= 40:
            if len(text) > 160:
                text = text[:157].rsplit(" ", 1)[0].rstrip(",;:") + "..."
            return text
    return ""


def page_context(app, pagename, templatename, context, doctree):
    base = app.config.html_baseurl
    if pagename in SKIP_PAGES or doctree is None:
        return

    title = re.sub(r"<[^>]+>", "", context.get("title", ""))
    description = description_of(doctree)
    url = urljoin(base, pagename + ".html")
    image = urljoin(base, "_static/og-image.png")
    is_home = pagename == app.config.root_doc
    full_title = app.config.html_title if is_home else f"{title} | {app.config.html_title}"

    tags = []
    if description and 'name="description"' not in context.get("metatags", ""):
        tags.append(f'<meta name="description" content="{escape(description)}" />')
    for prop, value in (
        ("og:type", "website" if is_home else "article"),
        ("og:site_name", "InferencePort AI Docs"),
        ("og:title", full_title),
        ("og:description", description),
        ("og:url", url),
        ("og:image", image),
    ):
        tags.append(f'<meta property="{prop}" content="{escape(value)}" />')
    tags.append('<meta name="twitter:card" content="summary_large_image" />')

    organization = {
        "@type": "Organization",
        "@id": "https://inferenceport.ai/#organization",
        "name": "InferencePort AI",
        "legalName": "InferencePort LLC",
        "url": "https://inferenceport.ai/",
    }
    crumbs = [("Docs", urljoin(base, "index.html"))]
    for parent in context.get("parents", []):
        crumbs.append((re.sub(r"<[^>]+>", "", parent["title"]), urljoin(url, parent["link"])))
    if not is_home:
        crumbs.append((title, url))
    graph = [organization, {
        "@type": "WebSite" if is_home else "TechArticle",
        "@id": url,
        "url": url,
        "name" if is_home else "headline": full_title if is_home else title,
        "description": description,
        "inLanguage": "en",
        "publisher": {"@id": organization["@id"]},
    }]
    if not is_home:
        graph.append({
            "@type": "BreadcrumbList",
            "itemListElement": [
                {"@type": "ListItem", "position": i, "name": name, "item": item}
                for i, (name, item) in enumerate(crumbs, start=1)
            ],
        })
    data = json.dumps({"@context": "https://schema.org", "@graph": graph}).replace("</", "<\\/")
    tags.append(f'<script type="application/ld+json">{data}</script>')

    existing = re.sub(r'<meta[^>]*name="viewport"[^>]*/?>\s*', "", context.get("metatags", ""))
    context["metatags"] = existing + "\n    " + "\n    ".join(tags)
    context["md_url"] = posixpath.basename(pagename) + ".md"
    if context.get("sourcename"):
        source = app.env.doc2path(pagename, base=False)
        context["github_edit_url"] = (
            "https://github.com/sharktide/inferenceport-ai/edit/main/docs/source/" + str(source)
        )


# ── Site files ──────────────────────────────────────────────────────────────

def toctree_sections(app) -> list[tuple[str, list[str]]]:
    """(caption, docnames in reading order) for each toctree on the home page."""
    env = app.env
    seen = {app.config.root_doc}

    def walk(docname: str) -> list[str]:
        if docname in seen:
            return []
        seen.add(docname)
        found = [docname]
        for child in env.toctree_includes.get(docname, []):
            found.extend(walk(child))
        return found

    sections = []
    for toctree in env.get_doctree(app.config.root_doc).findall(addnodes.toctree):
        docs = [d for _, ref in toctree["entries"] if ref in env.found_docs for d in walk(ref)]
        sections.append((toctree.get("caption") or "Docs", docs))
    return sections


def write_site_files(app, exception):
    if exception or app.builder.format != "html":
        return
    env, out, base = app.env, Path(app.outdir), app.config.html_baseurl

    pages: dict[str, tuple[str, str, str]] = {}
    for docname in sorted(env.found_docs):
        doctree = env.get_and_resolve_doctree(docname, app.builder, tags=app.tags)
        writer = Markdown(base, docname)
        body = "\n\n".join(b for b in writer.blocks(doctree, 0) if b.strip()) + "\n"
        title = env.titles[docname].astext()
        description = description_of(env.get_doctree(docname))
        pages[docname] = (title, description, body)
        target = out / f"{docname}.md"
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(body, encoding="utf-8")

    listed = [d for d in pages if "orphan" not in env.metadata.get(d, {})]
    sections = toctree_sections(app)
    in_order = [app.config.root_doc] + [d for _, docs in sections for d in docs]
    in_order += [d for d in listed if d not in in_order]

    index = [
        "# InferencePort AI Docs",
        "",
        "> " + pages[app.config.root_doc][1],
        "",
        "The API base URL is https://api.inferenceport.ai/v1. It accepts OpenAI-compatible requests",
        "with `Authorization: Bearer <API key>`. Every page below is plain Markdown.",
        f"All pages in one file: {urljoin(base, 'llms-full.txt')}",
    ]
    for caption, docs in sections:
        index += ["", f"## {caption}", ""]
        for docname in docs:
            title, description, _ = pages[docname]
            note = f": {description}" if description else ""
            index.append(f"- [{title}]({urljoin(base, docname + '.md')}){note}")
    index += ["", "## Website", "",
              "- [InferencePort AI](https://inferenceport.ai/llms.txt): company and product overview",
              "- [Pricing](https://inferenceport.ai/pricing.html): plans and usage rates"]
    (out / "llms.txt").write_text("\n".join(index) + "\n", encoding="utf-8")

    full = [
        f"<!-- Source: {urljoin(base, d + '.html')} -->\n\n{pages[d][2]}"
        for d in in_order if d in listed
    ]
    (out / "llms-full.txt").write_text("\n---\n\n".join(full), encoding="utf-8")

    urls = "".join(
        f"  <url><loc>{xml_escape(urljoin(base, d + '.html'))}</loc></url>\n" for d in listed
    )
    (out / "sitemap.xml").write_text(
        '<?xml version="1.0" encoding="UTF-8"?>\n'
        '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' + urls + "</urlset>\n",
        encoding="utf-8",
    )
    (out / "robots.txt").write_text(
        f"User-agent: *\nAllow: /\n\nSitemap: {urljoin(base, 'sitemap.xml')}\n", encoding="utf-8"
    )


def setup(app):
    app.connect("html-page-context", page_context)
    app.connect("build-finished", write_site_files)
    return {"version": "1.0", "parallel_read_safe": True, "parallel_write_safe": True}
