"""Check removed named TypeScript exports against surviving local imports."""
import posixpath
import re


DECLARATION = re.compile(
    r"^\s*export\s+(?:(?:declare|async|abstract)\s+)*(?:const|let|var|function|class|interface|type|enum|namespace)\s+([\w$]+)", re.M,
)
NAMED_LIST = r"(?:type\s+)?\{([^{};]*)\}"
REEXPORT = re.compile(r"^\s*export\s+" + NAMED_LIST, re.M)
IMPORT = re.compile(r"^\s*(?:import|export)\s+(?:[\w$]+\s*,\s*)?" + NAMED_LIST + r"\s+from\s+(['\"])([^'\"\n]+)\2", re.M)
WILDCARD = re.compile(r"^\s*export\s*\*\s*from\b", re.M)


def named_items(items, *, exported=False):
    names = set()
    for item in items.split(","):
        match = re.fullmatch(r"(?:type\s+)?([\w$]+)(?:\s+as\s+([\w$]+))?", item.strip())
        if match:
            names.add((match[2] if exported else None) or match[1])
    return names


def named_exports(source):
    names = set(DECLARATION.findall(source))
    for items in REEXPORT.findall(source):
        names.update(named_items(items, exported=True))
    return names


def resolves_to(importer, spec, module):
    if spec.startswith("."):
        stem = posixpath.normpath(posixpath.join(posixpath.dirname(importer), spec))
    elif spec.startswith("~/"):
        prefix, marker, _ = importer.partition("src/")
        if not marker or (prefix and not prefix.endswith("/")):
            return False
        stem = prefix + marker + spec[2:]
    else:
        return False
    stem = stem.removesuffix(".js").removesuffix(".jsx")
    return module in {stem, stem + ".ts", stem + ".tsx", stem + "/index.ts", stem + "/index.tsx"}


def broken_imports(git, before, after):
    modified = git("diff", "--name-only", "--diff-filter=M", "-z", before, after, "--", "*.ts", "*.tsx").stdout
    broken = []
    for module in filter(None, modified.split("\0")):
        current = git("show", f"{after}:{module}").stdout
        if WILDCARD.search(current):
            continue  # A star re-export can preserve a name declared elsewhere.
        removed = named_exports(git("show", f"{before}:{module}").stdout) - named_exports(current)
        if not removed:
            continue
        basename = posixpath.basename(module).rsplit(".", 1)[0]
        matches = git("grep", "-Flz", "-e", "/" + basename, after, "--", "*.ts", "*.tsx", check=False)
        if matches.returncode not in {0, 1}:
            raise ValueError("Could not check the named exports against surviving imports.")
        for entry in filter(None, matches.stdout.split("\0")):
            _, _, importer = entry.partition(":")
            if importer == module:
                continue
            for names, _, spec in IMPORT.findall(git("show", f"{after}:{importer}").stdout):
                if resolves_to(importer, spec, module) and (missing := sorted(removed & named_items(names))):
                    broken.append({"path": module, "importer": importer, "exports": missing})
                    if len(broken) == 12:
                        return broken
    return broken
