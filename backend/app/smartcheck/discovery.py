"""Scan a codebase (no AI): framework, screens, and the common areas to check.

Areas are found from code signals, so the same codebase always produces the
same plan. The LLM only writes tests for the plan; it never decides what exists.
"""
from __future__ import annotations

import json
import re
from dataclasses import asdict, dataclass, field
from pathlib import Path

SKIP_DIRS = {"node_modules", ".git", ".next", "dist", "build", "out", "coverage", ".autotest", ".turbo",
             ".vercel", ".expo", "android", "ios", "__tests__", "__mocks__", "public", "storybook-static"}
UI_EXTENSIONS = {".tsx", ".jsx", ".js", ".ts"}
MAX_SCREENS = 40

AUTH_LOGIN = re.compile(r"sign[-_ ]?in|log[-_ ]?in|\botp\b|verify[-_]?otp|forgot|reset[-_]?password", re.I)
AUTH_SIGNUP = re.compile(r"sign[-_ ]?up|register|registration|onboard|create[-_]?account|complete[-_]?profile", re.I)
PAYMENT = re.compile(r"razorpay|stripe|paypal|checkout|payment|pay[-_]?now|billing|subscription|cashfree|paytm", re.I)
# Payment code is recognised by SDK usage, not words: "stripe" alone is often a visual stripe.
PAYMENT_SDK = re.compile(r"""from\s+['"](@stripe/|stripe|razorpay|react-razorpay|@paypal/|@cashfreepayments/|paytm)|loadStripe\(|new\s+Razorpay\(|checkout\.razorpay\.com|js\.stripe\.com|paypal\.Buttons""", re.I)
NOTIFICATION_SCREEN = re.compile(r"notification", re.I)
SESSION_SIGNAL = re.compile(
    r"\blog[-_ ]?out\b|\bsign[-_ ]?out\b|\blogout\b|\bsignout\b|"
    r"\bsession\b|\brefresh[-_ ]?token\b|\btokenRefresh\b|"
    r"\b(auth|authentication)[-_ ]?(guard|middleware|provider)\b|"
    r"\b(protected|private)[-_ ]?route\b|\brequireAuth\b|\buseSession\b|\bsessionExpired\b", re.I)
ROLE_PERMISSION_SIGNAL = re.compile(
    r"\b(role|roles|permission|permissions|authorize|authorization|access control|"
    r"isAdmin|hasRole|hasPermission|canAccess|canEdit|canDelete|canView|canManage|canCreate|"
    r"RoleGuard|PermissionGuard)\b", re.I)
PERSISTENCE_SIGNAL = re.compile(
    r"\b(localStorage|sessionStorage|indexedDB|useMutation|mutateAsync|mutationFn|"
    r"save[A-Z]\w*|create[A-Z]\w*|update[A-Z]\w*|handleSubmit|onSubmit|persist)\b|"
    r"\.(post|put|patch)\s*\(", re.I)
INPUT_SIGNAL = re.compile(r"<(input|textarea|select)\b|<(Input|TextField|TextArea|Textarea|Select|OtpInput|InputOTP|PhoneInput|TextInput)\b"
                          r"|useForm\(|onSubmit|handleSubmit|type=[\"'](email|password|tel|number)[\"']", re.I)
TOAST_SIGNAL = re.compile(r"\btoast\b|sonner|useToast|notistack|enqueueSnackbar|Snackbar|showNotification|react-hot-toast", re.I)
TEST_FILE = re.compile(r"\.(test|spec|stories)\.[jt]sx?$")


@dataclass
class Screen:
    path: str            # file path relative to the project root
    route: str           # URL route, or the file stem when routes are not file based
    client: bool         # can be rendered in a browser-like test (not an async server component)
    inputs: int          # number of input-like signals


@dataclass
class Area:
    id: str
    kind: str            # login | signup | forms | payments | notifications | screens
    title: str
    files: list[str]
    reason: str


@dataclass
class Scan:
    root: str
    name: str
    framework: str               # next-app | next-pages | vite-react | cra | react-native | unknown
    framework_label: str
    supported: bool
    unsupported_reason: str
    package_manager: str
    has_node_modules: bool
    react_version: str
    aliases: dict[str, str]
    screens: list[Screen] = field(default_factory=list)
    areas: list[Area] = field(default_factory=list)
    not_found: list[str] = field(default_factory=list)
    uses_toasts: bool = False

    def to_dict(self) -> dict:
        return asdict(self)


def read_text(path: Path, limit: int | None = None) -> str:
    try:
        text = path.read_text(encoding="utf-8", errors="replace")
    except OSError:
        return ""
    return text[:limit] if limit else text


def load_json_lenient(path: Path) -> dict:
    """Parse package.json / tsconfig.json, tolerating comments and trailing commas."""
    text = read_text(path)
    if not text:
        return {}
    try:
        return json.loads(text)
    except json.JSONDecodeError:
        cleaned = re.sub(r"(?m)^\s*//.*$", "", text)
        cleaned = re.sub(r"/\*.*?\*/", "", cleaned, flags=re.S)
        cleaned = re.sub(r",(\s*[}\]])", r"\1", cleaned)
        try:
            return json.loads(cleaned)
        except json.JSONDecodeError:
            return {}


def iter_source_files(root: Path):
    stack = [root]
    while stack:
        current = stack.pop()
        try:
            entries = sorted(current.iterdir())
        except OSError:
            continue
        for entry in entries:
            if entry.is_dir():
                if entry.name not in SKIP_DIRS and not entry.name.startswith("."):
                    stack.append(entry)
            elif entry.suffix in UI_EXTENSIONS and not TEST_FILE.search(entry.name) and not entry.name.endswith(".d.ts"):
                yield entry


def detect_framework(root: Path, package: dict) -> tuple[str, str]:
    deps = {**package.get("dependencies", {}), **package.get("devDependencies", {})}
    if "react-native" in deps or "expo" in deps:
        return "react-native", "React Native"
    if "next" in deps:
        if (root / "src" / "app").is_dir() or (root / "app").is_dir():
            return "next-app", "Next.js (App Router)"
        return "next-pages", "Next.js (Pages Router)"
    if "react-scripts" in deps:
        return "cra", "React (Create React App)"
    if "react" in deps:
        return "vite-react", "React"
    return "unknown", "Not a React app"


def detect_manager(root: Path) -> str:
    for lockfile, manager in (("pnpm-lock.yaml", "pnpm"), ("yarn.lock", "yarn"), ("bun.lockb", "bun"), ("bun.lock", "bun")):
        if (root / lockfile).exists():
            return manager
    return "npm"


def detect_aliases(root: Path) -> dict[str, str]:
    """Map import aliases such as ``@/*`` to folders, from tsconfig/jsconfig."""
    for name in ("tsconfig.json", "jsconfig.json"):
        options = load_json_lenient(root / name).get("compilerOptions", {})
        paths = options.get("paths") or {}
        base = root / options.get("baseUrl", ".")
        aliases: dict[str, str] = {}
        for pattern, targets in paths.items():
            if not targets or not isinstance(targets, list):
                continue
            aliases[pattern.removesuffix("*").removesuffix("/") or pattern] = str((base / targets[0].removesuffix("*").removesuffix("/")).resolve())
        if aliases:
            return aliases
    return {}


def next_route(relative: Path, app_dir: Path) -> str:
    parts = [part for part in relative.relative_to(app_dir).parent.parts if not (part.startswith("(") and part.endswith(")"))]
    return "/" + "/".join(parts)


def find_screens(root: Path, framework: str) -> list[Screen]:
    screens: list[Screen] = []
    if framework == "next-app":
        app_dir = root / "src" / "app" if (root / "src" / "app").is_dir() else root / "app"
        candidates = [path for path in iter_source_files(app_dir) if path.stem == "page"]
        for path in candidates:
            text = read_text(path)
            relative = path.relative_to(root)
            is_client = bool(re.match(r"\s*['\"]use client['\"]", text)) or not re.search(r"export\s+default\s+async\s+function", text)
            screens.append(Screen(relative.as_posix(), next_route(path, app_dir) or "/", is_client, len(INPUT_SIGNAL.findall(text))))
    else:
        folders = ["pages", "screens", "views", "routes"]
        for base in (root / "src", root):
            for folder in folders:
                directory = base / folder
                if directory.is_dir():
                    for path in iter_source_files(directory):
                        if path.stem.startswith("_") or path.suffix not in {".tsx", ".jsx", ".js"}:
                            continue
                        text = read_text(path)
                        if "export default" not in text and not re.search(r"export\s+(function|const)\s+[A-Z]", text):
                            continue
                        relative = path.relative_to(root)
                        route = "/" + path.relative_to(directory).with_suffix("").as_posix().removesuffix("index").rstrip("/")
                        screens.append(Screen(relative.as_posix(), route or "/", True, len(INPUT_SIGNAL.findall(text))))
            if screens:
                break
    screens.sort(key=lambda screen: screen.route)
    return screens[:MAX_SCREENS]


def classify(path_text: str, text: str) -> set[str]:
    kinds: set[str] = set()
    # The path says most about a screen's purpose; the content confirms inputs exist.
    has_inputs = bool(INPUT_SIGNAL.search(text))
    if AUTH_LOGIN.search(path_text) and has_inputs:
        kinds.add("login")
    if AUTH_SIGNUP.search(path_text) and has_inputs:
        kinds.add("signup")
    if PAYMENT_SDK.search(text) or (PAYMENT.search(path_text) and has_inputs):
        kinds.add("payments")
    if NOTIFICATION_SCREEN.search(path_text):
        kinds.add("notifications")
    if SESSION_SIGNAL.search(path_text) or SESSION_SIGNAL.search(text):
        kinds.add("session")
    if ROLE_PERMISSION_SIGNAL.search(path_text) or ROLE_PERMISSION_SIGNAL.search(text):
        kinds.add("permissions")
    if PERSISTENCE_SIGNAL.search(text) and not (AUTH_LOGIN.search(path_text) or AUTH_SIGNUP.search(path_text)):
        kinds.add("persistence")
    if has_inputs and not kinds.intersection({"login", "signup", "payments", "notifications"}):
        kinds.add("forms")
    return kinds


def plan_areas(root: Path, screens: list[Screen]) -> tuple[list[Area], list[str], bool]:
    kinds = ("login", "signup", "forms", "payments", "notifications", "session", "permissions", "persistence")
    buckets: dict[str, list[tuple[int, str]]] = {kind: [] for kind in kinds}
    uses_toasts = False
    screen_paths = {screen.path for screen in screens}
    for path in iter_source_files(root):
        relative = path.relative_to(root).as_posix()
        text = read_text(path, 200_000)
        uses_toasts = uses_toasts or bool(TOAST_SIGNAL.search(text))
        # Look at screens, plus feature components (forms, wizards, modals) outside the routes folder.
        is_screen = relative in screen_paths
        looks_like_feature = bool(re.search(r"form|wizard|modal|dialog|checkout|login|signin|signup|register|otp|payment|account|profile|user|admin|auth|logout|signout|session|permission|access|role", relative, re.I))
        if not (is_screen or looks_like_feature):
            continue
        if re.search(r"/(base|ui|primitives|foundations|icons)/", relative):
            continue  # generic design-system building blocks, not user flows
        weight = len(INPUT_SIGNAL.findall(text)) + (5 if is_screen else 0)
        for kind in classify(relative, text):
            buckets[kind].append((weight, relative))

    limits = {"login": 2, "signup": 2, "forms": 4, "payments": 2, "notifications": 1,
              "session": 3, "permissions": 3, "persistence": 4}
    titles = {"login": "Login & sign-in", "signup": "Registration & sign-up", "forms": "Forms & input validation",
              "payments": "Payments", "notifications": "Notifications", "session": "Logout & session handling",
              "permissions": "Roles & permissions", "persistence": "Saved data"}
    reasons = {"login": "Sign-in screens found", "signup": "Sign-up / onboarding screens found",
               "forms": "Screens with input fields found", "payments": "Payment code found",
               "notifications": "Notification screens found", "session": "Session handling code found",
               "permissions": "Role or permission checks found", "persistence": "Data-saving code found"}
    areas: list[Area] = []
    not_found: list[str] = []
    claimed: set[str] = set()
    for kind in ("login", "signup", "payments", "notifications", "forms", "session", "permissions", "persistence"):
        cross_cutting = kind in {"session", "permissions", "persistence"}
        ranked = [path for _, path in sorted(buckets[kind], key=lambda item: (-item[0], item[1]))
                  if cross_cutting or path not in claimed]
        chosen = ranked[: limits[kind]]
        if not chosen:
            not_found.append(titles[kind])
            continue
        # Cross-cutting checks may need the same screen as a form or login area.
        if kind not in {"session", "permissions", "persistence"}:
            claimed.update(chosen)
        if kind == "forms":
            for index, path in enumerate(chosen, 1):
                areas.append(Area(f"forms-{index}", kind, f"Form: {Path(path).parent.name if Path(path).stem in ('page', 'index') else Path(path).stem}",
                                  [path], reasons[kind]))
        else:
            areas.append(Area(kind, kind, titles[kind], chosen, reasons[kind]))
    renderable = [screen.path for screen in screens if screen.client]
    if renderable:
        areas.append(Area("screens", "screens", "Every screen loads", renderable, f"{len(renderable)} screens found"))
    order = {"login": 0, "signup": 1, "session": 2, "permissions": 3, "persistence": 4,
             "payments": 5, "notifications": 6, "forms": 7, "screens": 8}
    areas.sort(key=lambda area: (order[area.kind], area.id))
    return areas, not_found, uses_toasts


def scan(root_text: str) -> Scan:
    root = Path(root_text).expanduser().resolve()
    if not root.is_dir():
        raise ValueError(f"Folder not found: {root}")
    package = load_json_lenient(root / "package.json")
    if not package:
        raise ValueError("No package.json found in this folder. Choose the top folder of a web app.")
    framework, label = detect_framework(root, package)
    deps = {**package.get("dependencies", {}), **package.get("devDependencies", {})}
    supported, reason = True, ""
    if framework == "react-native":
        supported, reason = False, "React Native apps are not supported yet. Web apps (React, Next.js) are."
    elif framework == "unknown":
        supported, reason = False, "Smart Check currently tests React and Next.js web apps."
    result = Scan(root=str(root), name=package.get("name") or root.name, framework=framework, framework_label=label,
                  supported=supported, unsupported_reason=reason, package_manager=detect_manager(root),
                  has_node_modules=(root / "node_modules").is_dir(), react_version=str(deps.get("react", "")),
                  aliases=detect_aliases(root))
    if supported:
        result.screens = find_screens(root, framework)
        result.areas, result.not_found, result.uses_toasts = plan_areas(root, result.screens)
    return result


# --- Source context for prompts -------------------------------------------

IMPORT_RE = re.compile(r"""(?:import|export)\s[^'"]*?from\s*['"]([^'"]+)['"]|import\s*\(\s*['"]([^'"]+)['"]\s*\)|require\(\s*['"]([^'"]+)['"]\s*\)""")
RESOLVE_EXTENSIONS = ("", ".tsx", ".ts", ".jsx", ".js", "/index.tsx", "/index.ts", "/index.jsx", "/index.js")


def resolve_import(root: Path, importer: Path, spec: str, aliases: dict[str, str]) -> Path | None:
    base: Path | None = None
    if spec.startswith("."):
        base = (importer.parent / spec)
    else:
        for prefix, target in sorted(aliases.items(), key=lambda item: -len(item[0])):
            if spec == prefix or spec.startswith(prefix + "/"):
                base = Path(target) / spec[len(prefix):].lstrip("/")
                break
    if base is None:
        return None
    for extension in RESOLVE_EXTENSIONS:
        candidate = Path(str(base) + extension)
        if candidate.is_file():
            try:
                candidate.resolve().relative_to(root)
            except ValueError:
                return None
            return candidate.resolve()
    return None


def local_imports(root: Path, path: Path, aliases: dict[str, str]) -> list[Path]:
    found: list[Path] = []
    for match in IMPORT_RE.finditer(read_text(path)):
        spec = next(group for group in match.groups() if group)
        resolved = resolve_import(root, path, spec, aliases)
        if resolved and resolved not in found and resolved.suffix in UI_EXTENSIONS | {".json"}:
            found.append(resolved)
    return found


def source_context(root: Path, files: list[str], aliases: dict[str, str], *, budget: int = 70_000, depth: int = 2) -> str:
    """The target files in full, then the local modules they import (breadth first) until the budget runs out."""
    chunks: list[str] = []
    used = 0
    seen: set[Path] = set()
    queue: list[tuple[Path, int]] = [((root / file).resolve(), 0) for file in files]
    while queue:
        path, level = queue.pop(0)
        if path in seen:
            continue
        seen.add(path)
        text = read_text(path)
        is_target = level == 0
        if not is_target:
            # Imported helpers matter for their exports and validation rules, not their styling.
            text = text[:12_000]
        if used + len(text) > budget and not is_target:
            continue
        relative = path.relative_to(root).as_posix()
        chunks.append(f"===== FILE: {relative} {'(component under test)' if is_target else '(imported by it)'} =====\n{text}")
        used += len(text)
        if level < depth:
            queue.extend((child, level + 1) for child in local_imports(root, path, aliases))
    return "\n\n".join(chunks)
