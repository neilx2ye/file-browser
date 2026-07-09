const state = {
  cwd: "/",
  parent: null,
  entries: [],
  selectedPath: null,
  selectedEntry: null,
  selectedPaths: new Set(),
  visibleEntries: [],
  selectionAnchorPath: null,
  previewData: null,
  editMode: false,
  fullscreenFallback: false,
  floatingWindows: new Map(),
  nextFloatingId: 1,
  floatingZIndex: 1200,
  previewRequestId: 0,
};

const pathInput = document.getElementById("pathInput");
const pathForm = document.getElementById("pathForm");
const refreshButton = document.getElementById("refreshButton");
const upButton = document.getElementById("upButton");
const uploadButton = document.getElementById("uploadButton");
const uploadInput = document.getElementById("uploadInput");
const uploadFolderButton = document.getElementById("uploadFolderButton");
const uploadFolderInput = document.getElementById("uploadFolderInput");
const newFolderButton = document.getElementById("newFolderButton");
const newFileButton = document.getElementById("newFileButton");
const filterInput = document.getElementById("filterInput");
const breadcrumbs = document.getElementById("breadcrumbs");
const fileRows = document.getElementById("fileRows");
const listStatus = document.getElementById("listStatus");
const diskStatus = document.getElementById("diskStatus");
const uploadProgress = document.getElementById("uploadProgress");
const uploadProgressText = document.getElementById("uploadProgressText");
const uploadProgressPercent = document.getElementById("uploadProgressPercent");
const uploadProgressTrack = document.getElementById("uploadProgressTrack");
const uploadProgressBar = document.getElementById("uploadProgressBar");
const selectedName = document.getElementById("selectedName");
const selectedMeta = document.getElementById("selectedMeta");
const previewBody = document.getElementById("previewBody");
const rawLink = document.getElementById("rawLink");
const downloadLink = document.getElementById("downloadLink");
const workspace = document.querySelector(".workspace");
const browserPane = document.querySelector(".browser-pane");
const previewPane = document.querySelector(".preview-pane");
const paneResizer = document.getElementById("paneResizer");
const actionsMenuButton = document.getElementById("actionsMenuButton");
const previewActionMenu = document.getElementById("previewActionMenu");
const fullscreenButton = document.getElementById("fullscreenButton");
const floatButton = document.getElementById("floatButton");
const editButton = document.getElementById("editButton");
const renameButton = document.getElementById("renameButton");
const moveButton = document.getElementById("moveButton");
const saveButton = document.getElementById("saveButton");
const cancelEditButton = document.getElementById("cancelEditButton");
const deleteButton = document.getElementById("deleteButton");
const floatingLayer = document.getElementById("floatingLayer");
const SESSION_PATH_KEY = "fileBrowser.currentPath";
const BROWSER_PANE_WIDTH_KEY = "fileBrowser.browserPaneWidth";
const DELETE_CONFIRMATION = "yes";
const MIN_BROWSER_PANE_WIDTH = 320;
const MIN_PREVIEW_PANE_WIDTH = 320;
const PANE_RESIZER_STEP = 24;
const MARKDOWN_EXTENSIONS = new Set(["md", "markdown", "mdown", "mkd", "mkdn"]);
const MARKDOWN_LINK_SCHEMES = new Set(["http:", "https:", "mailto:", "tel:"]);
const MARKDOWN_IMAGE_SCHEMES = new Set(["http:", "https:"]);
let markdownHeadingIds = null;
let preferredBrowserPaneWidth = null;
let activeBrowserPaneWidth = null;
let paneResizeDrag = null;
let rowSelectionDrag = null;
let rowOpenCandidate = null;

const ROW_OPEN_DOUBLE_CLICK_MS = 450;
const ROW_OPEN_DOUBLE_CLICK_DISTANCE = 8;

function apiUrl(route, path) {
  const params = new URLSearchParams({ path });
  return `${route}?${params.toString()}`;
}

async function postJson(route, payload) {
  const response = await fetch(route, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || response.statusText);
  return data;
}

function postForm(route, formData, onProgress) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", route);

    xhr.upload.addEventListener("progress", (event) => {
      onProgress?.({
        loaded: event.loaded,
        total: event.total,
        lengthComputable: event.lengthComputable,
      });
    });

    xhr.addEventListener("load", () => {
      let data = {};
      try {
        data = xhr.responseText ? JSON.parse(xhr.responseText) : {};
      } catch {
        data = { error: xhr.statusText || "Invalid server response" };
      }

      if (xhr.status >= 200 && xhr.status < 300) {
        resolve(data);
        return;
      }

      const error = new Error(data.error || xhr.statusText || "Upload failed");
      error.status = xhr.status;
      error.data = data;
      reject(error);
    });

    xhr.addEventListener("error", () => {
      reject(new Error("Upload failed"));
    });

    xhr.addEventListener("abort", () => {
      reject(new Error("Upload cancelled"));
    });

    xhr.send(formData);
  });
}

function describeCount(count, singular, plural = `${singular}s`) {
  return `${count} ${count === 1 ? singular : plural}`;
}

function savedPath() {
  try {
    const path = sessionStorage.getItem(SESSION_PATH_KEY);
    return path || "/";
  } catch {
    return "/";
  }
}

function saveCurrentPath(path) {
  try {
    sessionStorage.setItem(SESSION_PATH_KEY, path);
  } catch {
    // The app still works when browser storage is unavailable.
  }
}

function showUploadProgress(message) {
  uploadProgress.hidden = false;
  uploadProgressText.textContent = message;
  updateUploadProgress({ loaded: 0, total: 0, lengthComputable: false });
}

function updateUploadProgress(progress) {
  if (progress.lengthComputable && progress.total > 0) {
    const percent = Math.min(100, Math.max(0, Math.round((progress.loaded / progress.total) * 100)));
    uploadProgress.classList.remove("upload-progress-indeterminate");
    uploadProgressPercent.textContent = percent >= 100 ? "Processing" : `${percent}%`;
    uploadProgressBar.style.width = `${percent}%`;
    uploadProgressTrack.setAttribute("aria-valuenow", String(percent));
    if (percent >= 100) {
      uploadProgressText.textContent = "Upload sent. Waiting for server";
      uploadProgressTrack.setAttribute("aria-busy", "true");
    } else {
      uploadProgressTrack.removeAttribute("aria-busy");
    }
  } else {
    uploadProgress.classList.add("upload-progress-indeterminate");
    uploadProgressPercent.textContent = "Uploading";
    uploadProgressBar.style.width = "";
    uploadProgressTrack.removeAttribute("aria-valuenow");
    uploadProgressTrack.setAttribute("aria-busy", "true");
  }
}

function setUploadProcessing(message, label = "Processing") {
  uploadProgress.classList.remove("upload-progress-indeterminate");
  uploadProgress.hidden = false;
  uploadProgressText.textContent = message;
  uploadProgressPercent.textContent = label;
  uploadProgressBar.style.width = "100%";
  uploadProgressTrack.setAttribute("aria-valuenow", "100");
  uploadProgressTrack.setAttribute("aria-busy", "true");
}

function finishUploadProgress(message) {
  uploadProgress.classList.remove("upload-progress-indeterminate");
  uploadProgress.hidden = false;
  uploadProgressText.textContent = message;
  uploadProgressPercent.textContent = "100%";
  uploadProgressBar.style.width = "100%";
  uploadProgressTrack.setAttribute("aria-valuenow", "100");
  uploadProgressTrack.removeAttribute("aria-busy");
}

function hideUploadProgress() {
  uploadProgress.hidden = true;
  uploadProgress.classList.remove("upload-progress-indeterminate");
  uploadProgressBar.style.width = "0";
  uploadProgressPercent.textContent = "0%";
  uploadProgressTrack.setAttribute("aria-valuenow", "0");
  uploadProgressTrack.removeAttribute("aria-busy");
}

function isPreviewFullscreen() {
  return document.fullscreenElement === previewPane || state.fullscreenFallback;
}

function canEditSelected() {
  return (
    hasSingleSelectedEntry() &&
    state.previewData?.type === "text" &&
    !state.previewData?.truncated &&
    state.previewData?.editable !== false
  );
}

function canFloatSelected() {
  return (
    hasSingleSelectedEntry() &&
    ["file", "symlink"].includes(state.selectedEntry.kind) &&
    state.previewData
  );
}

function canManageSelected() {
  return (
    hasSingleSelectedEntry() &&
    ["directory", "file", "symlink"].includes(state.selectedEntry.kind)
  );
}

function canDeleteSelected() {
  const entries = selectedEntries();
  return (
    entries.length > 0 &&
    entries.every((entry) => ["directory", "file", "symlink"].includes(entry.kind))
  );
}

function selectedEntries() {
  return state.entries.filter((entry) => state.selectedPaths.has(entry.path));
}

function selectedEntryCount() {
  return state.selectedPaths.size;
}

function hasSingleSelectedEntry() {
  return (
    selectedEntryCount() === 1 &&
    Boolean(state.selectedEntry) &&
    state.selectedPaths.has(state.selectedEntry.path)
  );
}

function isEntrySelected(path) {
  return state.selectedPaths.has(path);
}

function invalidatePreviewRequest() {
  state.previewRequestId += 1;
  return state.previewRequestId;
}

function setSelection(paths, focusPath = null, anchorPath = focusPath) {
  const uniquePaths = Array.from(new Set(paths)).filter(Boolean);
  state.selectedPaths = new Set(uniquePaths);

  const resolvedFocusPath =
    focusPath && state.selectedPaths.has(focusPath)
      ? focusPath
      : uniquePaths[uniquePaths.length - 1] || null;

  state.selectedPath = resolvedFocusPath;
  state.selectedEntry = resolvedFocusPath
    ? state.entries.find((entry) => entry.path === resolvedFocusPath) || null
    : null;
  state.selectionAnchorPath =
    anchorPath && state.selectedPaths.has(anchorPath)
      ? anchorPath
      : resolvedFocusPath;
}

function isSameSelection(paths, focusPath = null) {
  const uniquePaths = Array.from(new Set(paths)).filter(Boolean);
  if (uniquePaths.length !== state.selectedPaths.size) return false;
  for (const path of uniquePaths) {
    if (!state.selectedPaths.has(path)) return false;
  }

  const resolvedFocusPath =
    focusPath && uniquePaths.includes(focusPath)
      ? focusPath
      : uniquePaths[uniquePaths.length - 1] || null;
  return resolvedFocusPath === (state.selectedPath || null);
}

function canApplySelection(paths, focusPath = null) {
  if (!state.editMode) return true;
  if (isSameSelection(paths, focusPath)) return true;
  return confirmDiscardEdit();
}

function deleteTargetLabel(entry) {
  if (entry.kind === "directory") return "folder and all of its contents";
  if (entry.kind === "symlink") return "symlink";
  return "file";
}

function selectedEntriesSummary(entries = selectedEntries()) {
  const counts = {
    directory: 0,
    file: 0,
    symlink: 0,
    other: 0,
  };
  let totalSize = 0;
  let totalSizeEntries = 0;

  for (const entry of entries) {
    if (entry.kind === "directory") {
      counts.directory += 1;
      continue;
    }
    if (entry.kind === "file") {
      counts.file += 1;
    } else if (entry.kind === "symlink") {
      counts.symlink += 1;
    } else {
      counts.other += 1;
    }

    if (Number.isFinite(entry.size)) {
      totalSize += entry.size;
      totalSizeEntries += 1;
    }
  }

  const parts = [];
  if (counts.file) parts.push(describeCount(counts.file, "file"));
  if (counts.directory) parts.push(describeCount(counts.directory, "folder"));
  if (counts.symlink) parts.push(describeCount(counts.symlink, "symlink"));
  if (counts.other) parts.push(describeCount(counts.other, "special file"));
  if (totalSizeEntries) parts.push(`${formatSize(totalSize, "file")} total`);
  return parts.join(" | ");
}

function deleteConfirmationMessage(entries) {
  if (entries.length === 1) {
    const [entry] = entries;
    return `Type "${DELETE_CONFIRMATION}" to delete this ${deleteTargetLabel(entry)}: ${entry.name}.`;
  }

  const shown = entries
    .slice(0, 4)
    .map((entry) => entry.name)
    .join(", ");
  const more = entries.length > 4 ? ` and ${entries.length - 4} more` : "";
  return `Type "${DELETE_CONFIRMATION}" to delete ${describeCount(entries.length, "item")}: ${shown}${more}.`;
}

function updateActionState() {
  const editing = state.editMode;
  floatButton.disabled = !canFloatSelected();
  editButton.disabled = !canEditSelected() || editing;
  renameButton.disabled = !canManageSelected() || editing;
  moveButton.disabled = !canManageSelected() || editing;
  deleteButton.disabled = !canDeleteSelected() || editing;
  saveButton.hidden = !editing;
  cancelEditButton.hidden = !editing;
  editButton.hidden = editing;
  fullscreenButton.textContent = isPreviewFullscreen() ? "Exit" : "Fullscreen";
  fullscreenButton.setAttribute(
    "aria-label",
    isPreviewFullscreen() ? "Exit fullscreen" : "Fullscreen"
  );
  fullscreenButton.title = fullscreenButton.getAttribute("aria-label");
}

function isActionMenuOpen() {
  return !previewActionMenu.hidden;
}

function actionMenuItems() {
  return Array.from(previewActionMenu.querySelectorAll(".menu-item")).filter(
    (item) => !item.hidden
  );
}

function isActionMenuItemEnabled(item) {
  return (
    item &&
    !item.hidden &&
    !item.disabled &&
    item.getAttribute("aria-disabled") !== "true" &&
    (item.tagName !== "A" || Boolean(item.href))
  );
}

function enabledActionMenuItems() {
  return actionMenuItems().filter(isActionMenuItemEnabled);
}

function positionActionMenu(x, y, alignRight = false) {
  const margin = 8;
  const menuRect = previewActionMenu.getBoundingClientRect();
  const viewportWidth = document.documentElement.clientWidth || window.innerWidth;
  const viewportHeight = document.documentElement.clientHeight || window.innerHeight;
  const preferredLeft = alignRight ? x - menuRect.width : x;
  const maxLeft = Math.max(margin, viewportWidth - menuRect.width - margin);
  const maxTop = Math.max(margin, viewportHeight - menuRect.height - margin);
  const left = clamp(preferredLeft, margin, maxLeft);
  const top = clamp(y, margin, maxTop);

  previewActionMenu.style.left = `${left}px`;
  previewActionMenu.style.top = `${top}px`;
}

function openActionMenu(x, y, options = {}) {
  updateActionState();
  previewActionMenu.hidden = false;
  previewActionMenu.style.visibility = "hidden";
  actionsMenuButton.setAttribute("aria-expanded", "true");
  positionActionMenu(x, y, options.alignRight);
  previewActionMenu.style.visibility = "";

  const [firstItem] = enabledActionMenuItems();
  firstItem?.focus();
}

function openActionMenuFromButton() {
  const rect = actionsMenuButton.getBoundingClientRect();
  openActionMenu(rect.right, rect.bottom + 6, { alignRight: true });
}

function closeActionMenu() {
  if (!isActionMenuOpen()) return;
  previewActionMenu.hidden = true;
  actionsMenuButton.setAttribute("aria-expanded", "false");
}

function shouldUseNativeContextMenu(target) {
  return Boolean(
    target?.closest?.("#previewActionMenu, input, textarea, select, option")
  );
}

function updateSelectedEntryFromPreview(data) {
  if (!state.selectedEntry) return;
  state.selectedEntry.size = data.size;
  state.selectedEntry.mtime = data.mtime;
  state.selectedEntry.mtimeNs = data.mtimeNs;
  state.selectedEntry.mode = data.mode;
  state.selectedEntry.uid = data.uid;
  state.selectedEntry.gid = data.gid;
}

function formatSize(size, kind) {
  if (kind === "directory") return "--";
  if (!Number.isFinite(size)) return "--";
  const units = ["B", "KB", "MB", "GB", "TB", "PB"];
  let value = size;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  if (unit === 0) return `${value} ${units[unit]}`;
  return `${value.toFixed(value >= 10 ? 1 : 2)} ${units[unit]}`;
}

function formatDiskPercent(value) {
  if (!Number.isFinite(value)) return "--";
  return `${value.toFixed(value >= 10 ? 1 : 2)}%`;
}

function formatDate(value) {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleString();
}

const EXTENSION_TYPES = new Map([
  ["jpg", ["image", "IMG", "Image"]],
  ["jpeg", ["image", "IMG", "Image"]],
  ["png", ["image", "IMG", "Image"]],
  ["gif", ["image", "GIF", "Image"]],
  ["webp", ["image", "IMG", "Image"]],
  ["svg", ["image", "SVG", "Vector image"]],
  ["ico", ["image", "ICO", "Icon"]],
  ["bmp", ["image", "BMP", "Image"]],
  ["tif", ["image", "TIF", "Image"]],
  ["tiff", ["image", "TIF", "Image"]],
  ["mp4", ["video", "MP4", "Video"]],
  ["m4v", ["video", "M4V", "Video"]],
  ["mov", ["video", "MOV", "Video"]],
  ["mkv", ["video", "MKV", "Video"]],
  ["webm", ["video", "WEBM", "Video"]],
  ["avi", ["video", "AVI", "Video"]],
  ["mp3", ["audio", "MP3", "Audio"]],
  ["wav", ["audio", "WAV", "Audio"]],
  ["flac", ["audio", "FLAC", "Audio"]],
  ["aac", ["audio", "AAC", "Audio"]],
  ["m4a", ["audio", "M4A", "Audio"]],
  ["ogg", ["audio", "OGG", "Audio"]],
  ["pdf", ["pdf", "PDF", "PDF document"]],
  ["doc", ["word", "DOC", "Word document"]],
  ["docx", ["word", "DOCX", "Word document"]],
  ["rtf", ["word", "RTF", "Rich text document"]],
  ["xls", ["sheet", "XLS", "Spreadsheet"]],
  ["xlsx", ["sheet", "XLSX", "Spreadsheet"]],
  ["csv", ["sheet", "CSV", "Spreadsheet"]],
  ["tsv", ["sheet", "TSV", "Spreadsheet"]],
  ["ppt", ["slide", "PPT", "Presentation"]],
  ["pptx", ["slide", "PPTX", "Presentation"]],
  ["zip", ["archive", "ZIP", "Archive"]],
  ["rar", ["archive", "RAR", "Archive"]],
  ["7z", ["archive", "7Z", "Archive"]],
  ["tar", ["archive", "TAR", "Archive"]],
  ["gz", ["archive", "GZ", "Archive"]],
  ["bz2", ["archive", "BZ2", "Archive"]],
  ["xz", ["archive", "XZ", "Archive"]],
  ["js", ["code", "JS", "JavaScript source"]],
  ["mjs", ["code", "JS", "JavaScript source"]],
  ["cjs", ["code", "JS", "JavaScript source"]],
  ["ts", ["code", "TS", "TypeScript source"]],
  ["tsx", ["code", "TSX", "TypeScript React source"]],
  ["jsx", ["code", "JSX", "JavaScript React source"]],
  ["py", ["code", "PY", "Python source"]],
  ["go", ["code", "GO", "Go source"]],
  ["rs", ["code", "RS", "Rust source"]],
  ["java", ["code", "JAVA", "Java source"]],
  ["c", ["code", "C", "C source"]],
  ["h", ["code", "H", "Header source"]],
  ["cpp", ["code", "CPP", "C++ source"]],
  ["hpp", ["code", "HPP", "C++ header source"]],
  ["cs", ["code", "CS", "C# source"]],
  ["php", ["code", "PHP", "PHP source"]],
  ["rb", ["code", "RB", "Ruby source"]],
  ["swift", ["code", "SWIFT", "Swift source"]],
  ["kt", ["code", "KT", "Kotlin source"]],
  ["sh", ["terminal", "SH", "Shell script"]],
  ["bash", ["terminal", "BASH", "Shell script"]],
  ["zsh", ["terminal", "ZSH", "Shell script"]],
  ["fish", ["terminal", "FISH", "Shell script"]],
  ["ps1", ["terminal", "PS1", "PowerShell script"]],
  ["html", ["markup", "HTML", "HTML document"]],
  ["htm", ["markup", "HTML", "HTML document"]],
  ["css", ["markup", "CSS", "Stylesheet"]],
  ["scss", ["markup", "SCSS", "Stylesheet"]],
  ["xml", ["markup", "XML", "XML document"]],
  ["md", ["text", "MD", "Markdown document"]],
  ["txt", ["text", "TXT", "Text document"]],
  ["log", ["text", "LOG", "Log file"]],
  ["json", ["config", "JSON", "JSON data"]],
  ["yaml", ["config", "YAML", "YAML config"]],
  ["yml", ["config", "YAML", "YAML config"]],
  ["toml", ["config", "TOML", "TOML config"]],
  ["ini", ["config", "INI", "Config file"]],
  ["env", ["config", "ENV", "Environment config"]],
  ["conf", ["config", "CONF", "Config file"]],
  ["sqlite", ["database", "DB", "Database"]],
  ["sqlite3", ["database", "DB", "Database"]],
  ["db", ["database", "DB", "Database"]],
  ["sql", ["database", "SQL", "SQL file"]],
  ["exe", ["binary", "EXE", "Executable"]],
  ["bin", ["binary", "BIN", "Binary file"]],
  ["dmg", ["binary", "DMG", "Disk image"]],
  ["iso", ["binary", "ISO", "Disk image"]],
]);

function extensionOf(name) {
  const dot = name.lastIndexOf(".");
  if (dot <= 0 || dot === name.length - 1) return "";
  return name.slice(dot + 1).toLowerCase();
}

function fileVisual(entry) {
  if (entry.kind === "directory" || entry.navigable) {
    return { icon: "folder", label: "", title: "Folder" };
  }

  if (entry.kind !== "file" && entry.kind !== "symlink") {
    return { icon: "special", label: "SYS", title: "Special file" };
  }

  const extension = extensionOf(entry.name);
  const mapped = EXTENSION_TYPES.get(extension);
  if (mapped) {
    const [icon, label, title] = mapped;
    return { icon, label, title };
  }

  if (extension) {
    return {
      icon: "generic",
      label: extension.slice(0, 4).toUpperCase(),
      title: `${extension.toUpperCase()} file`,
    };
  }

  return { icon: "generic", label: "", title: "File" };
}

function createFileIcon(entry) {
  const visual = fileVisual(entry);
  const icon = document.createElement("span");
  icon.className = `file-icon file-icon-${visual.icon}`;
  icon.title = visual.title;
  icon.setAttribute("aria-hidden", "true");

  if (visual.label) {
    const label = document.createElement("span");
    label.className = "file-icon-label";
    label.textContent = visual.label;
    icon.appendChild(label);
  }

  if (entry.kind === "symlink") {
    const marker = document.createElement("span");
    marker.className = "shortcut-mark";
    icon.appendChild(marker);
  }

  return icon;
}

function setLinks(path, enabled) {
  const options =
    typeof enabled === "object"
      ? enabled
      : { raw: Boolean(enabled), download: Boolean(enabled) };
  const rawEnabled = Boolean(options.raw);
  const downloadEnabled = Boolean(options.download);

  if (rawEnabled) {
    rawLink.href = apiUrl("/api/raw", path);
    rawLink.removeAttribute("aria-disabled");
  } else {
    rawLink.removeAttribute("href");
    rawLink.setAttribute("aria-disabled", "true");
  }

  if (downloadEnabled) {
    downloadLink.href = apiUrl("/api/download", path);
    downloadLink.removeAttribute("aria-disabled");
  } else {
    downloadLink.removeAttribute("href");
    downloadLink.setAttribute("aria-disabled", "true");
  }

  downloadLink.textContent = options.downloadLabel || "Download";
}

function renderPreviewMessage(target, message, className = "empty-state") {
  target.innerHTML = "";
  const div = document.createElement("div");
  div.className = className;
  div.textContent = message;
  target.appendChild(div);
}

function setPreviewMessage(message, className = "empty-state") {
  renderPreviewMessage(previewBody, message, className);
  updateActionState();
}

function updateSelectedMeta(data, suffix = "") {
  selectedMeta.textContent = `${data.path} | ${formatSize(data.size, "file")} | ${data.mode} | ${data.mime}${suffix}`;
}

function renderTextPreview(data, target = previewBody) {
  target.innerHTML = "";
  const pre = document.createElement("pre");
  pre.className = "text-preview";
  pre.textContent = data.truncated
    ? `${data.text}\n\n[truncated at 1 MB]`
    : data.text;
  target.appendChild(pre);
}

function isMarkdownPreview(data) {
  if (data.type !== "text") return false;
  const extension = extensionOf(data.name || data.path || "");
  return MARKDOWN_EXTENSIONS.has(extension) || data.mime === "text/markdown";
}

function lineIndent(line) {
  const match = line.match(/^ */);
  return match ? match[0].length : 0;
}

function isBlankMarkdownLine(line) {
  return /^\s*$/.test(line);
}

function markdownListItem(line) {
  const match = line.match(/^(\s{0,12})([-+*]|\d+[.)])\s+(.*)$/);
  if (!match) return null;
  return {
    indent: match[1].length,
    marker: match[2],
    ordered: /^\d/.test(match[2]),
    content: match[3],
  };
}

function isMarkdownFence(line) {
  return line.match(/^\s{0,3}(`{3,}|~{3,})\s*(.*)$/);
}

function isMarkdownHeading(line) {
  return line.match(/^\s{0,3}(#{1,6})\s+(.+?)\s*#*\s*$/);
}

function isMarkdownRule(line) {
  return /^\s{0,3}([-*_])(?:\s*\1){2,}\s*$/.test(line);
}

function splitMarkdownTableRow(line) {
  let text = line.trim();
  if (text.startsWith("|")) text = text.slice(1);
  if (text.endsWith("|")) text = text.slice(0, -1);

  const cells = [];
  let current = "";
  let escaped = false;
  for (const char of text) {
    if (escaped) {
      current += char;
      escaped = false;
      continue;
    }
    if (char === "\\") {
      escaped = true;
      continue;
    }
    if (char === "|") {
      cells.push(current.trim());
      current = "";
      continue;
    }
    current += char;
  }
  cells.push(current.trim());
  return cells;
}

function markdownTableAlignments(line) {
  const cells = splitMarkdownTableRow(line);
  if (!cells.length) return null;
  const alignments = [];
  for (const cell of cells) {
    if (!/^:?-{3,}:?$/.test(cell.trim())) return null;
    if (cell.startsWith(":") && cell.endsWith(":")) {
      alignments.push("center");
    } else if (cell.endsWith(":")) {
      alignments.push("right");
    } else {
      alignments.push("left");
    }
  }
  return alignments;
}

function isMarkdownTable(lines, index, end) {
  return (
    index + 1 < end &&
    lines[index].includes("|") &&
    Boolean(markdownTableAlignments(lines[index + 1]))
  );
}

function isMarkdownBlockStart(lines, index, end) {
  const line = lines[index];
  if (isBlankMarkdownLine(line)) return true;
  if (isMarkdownFence(line)) return true;
  if (isMarkdownHeading(line)) return true;
  if (isMarkdownRule(line)) return true;
  if (/^\s{0,3}>/.test(line)) return true;
  if (markdownListItem(line)) return true;
  if (lineIndent(line) >= 4) return true;
  return isMarkdownTable(lines, index, end);
}

function normalizeMarkdownPath(path) {
  const parts = path.split("/");
  const stack = [];
  for (const part of parts) {
    if (!part || part === ".") continue;
    if (part === "..") {
      stack.pop();
      continue;
    }
    stack.push(part);
  }
  return `/${stack.join("/")}`;
}

function markdownBaseDir(basePath) {
  const slash = basePath.lastIndexOf("/");
  return slash > 0 ? basePath.slice(0, slash) : "/";
}

function resolveMarkdownLocalPath(basePath, href) {
  const hashIndex = href.indexOf("#");
  const pathPart = hashIndex >= 0 ? href.slice(0, hashIndex) : href;
  const hash = hashIndex >= 0 ? href.slice(hashIndex) : "";
  if (!pathPart) return hash || "";

  const combined = pathPart.startsWith("/")
    ? pathPart
    : `${markdownBaseDir(basePath)}/${pathPart}`;
  return `${apiUrl("/api/raw", normalizeMarkdownPath(combined))}${hash}`;
}

function safeMarkdownHref(href, basePath) {
  const trimmed = href.trim();
  if (!trimmed) return "";
  if (trimmed.startsWith("#")) return trimmed;

  if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed) || trimmed.startsWith("//")) {
    try {
      const url = new URL(trimmed, window.location.href);
      return MARKDOWN_LINK_SCHEMES.has(url.protocol) ? url.href : "";
    } catch {
      return "";
    }
  }

  return resolveMarkdownLocalPath(basePath, trimmed);
}

function safeMarkdownImageSrc(src, basePath) {
  const trimmed = src.trim();
  if (!trimmed) return "";

  if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed) || trimmed.startsWith("//")) {
    try {
      const url = new URL(trimmed, window.location.href);
      return MARKDOWN_IMAGE_SCHEMES.has(url.protocol) ? url.href : "";
    } catch {
      return "";
    }
  }

  return resolveMarkdownLocalPath(basePath, trimmed);
}

function safeMarkdownAutolink(target) {
  const trimmed = target.trim();
  if (!trimmed) return "";

  if (/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(trimmed)) {
    return `mailto:${trimmed}`;
  }

  if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed) || trimmed.startsWith("//")) {
    try {
      const url = new URL(trimmed, window.location.href);
      return MARKDOWN_LINK_SCHEMES.has(url.protocol) ? url.href : "";
    } catch {
      return "";
    }
  }

  return "";
}

function shouldOpenMarkdownLinkInNewWindow(href) {
  return !href.startsWith("#") && !href.startsWith("mailto:") && !href.startsWith("tel:");
}

function findMarkdownLinkEnd(text, openParenIndex) {
  let depth = 0;
  let quote = "";
  for (let index = openParenIndex + 1; index < text.length; index += 1) {
    const char = text[index];
    if (char === "\\" && index + 1 < text.length) {
      index += 1;
      continue;
    }
    if (quote) {
      if (char === quote) quote = "";
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      continue;
    }
    if (char === "(") {
      depth += 1;
      continue;
    }
    if (char === ")") {
      if (depth === 0) return index;
      depth -= 1;
    }
  }
  return -1;
}

function parseMarkdownLinkTarget(rawTarget) {
  let target = rawTarget.trim();
  let title = "";
  const titleMatch = target.match(/\s+["']([^"']*)["']\s*$/);
  if (titleMatch) {
    title = titleMatch[1];
    target = target.slice(0, titleMatch.index).trim();
  }
  if (target.startsWith("<") && target.endsWith(">")) {
    target = target.slice(1, -1).trim();
  }
  return { target, title };
}

function markdownHeadingId(text) {
  const base =
    text
      .toLowerCase()
      .replace(/[`*_~[\]()!]/g, "")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || "section";
  if (!markdownHeadingIds) return base;

  const count = markdownHeadingIds.get(base) || 0;
  markdownHeadingIds.set(base, count + 1);
  return count ? `${base}-${count + 1}` : base;
}

function appendMarkdownInline(parent, text, basePath) {
  let index = 0;

  const appendTextUntil = (nextIndex) => {
    if (nextIndex > index) {
      parent.appendChild(document.createTextNode(text.slice(index, nextIndex)));
      index = nextIndex;
    }
  };

  while (index < text.length) {
    const rest = text.slice(index);

    if (rest.startsWith("\\") && index + 1 < text.length) {
      parent.appendChild(document.createTextNode(text[index + 1]));
      index += 2;
      continue;
    }

    if (rest.startsWith("\n")) {
      parent.appendChild(document.createElement("br"));
      index += 1;
      continue;
    }

    if (rest.startsWith("`")) {
      const close = text.indexOf("`", index + 1);
      if (close > index + 1) {
        const code = document.createElement("code");
        code.textContent = text.slice(index + 1, close);
        parent.appendChild(code);
        index = close + 1;
        continue;
      }
    }

    if (rest.startsWith("![") || rest.startsWith("[")) {
      const image = rest.startsWith("![");
      const labelStart = index + (image ? 2 : 1);
      const labelEnd = text.indexOf("]", labelStart);
      if (labelEnd !== -1 && text[labelEnd + 1] === "(") {
        const targetEnd = findMarkdownLinkEnd(text, labelEnd + 1);
        if (targetEnd !== -1) {
          const label = text.slice(labelStart, labelEnd);
          const { target, title } = parseMarkdownLinkTarget(
            text.slice(labelEnd + 2, targetEnd)
          );

          if (image) {
            const src = safeMarkdownImageSrc(target, basePath);
            if (src) {
              const img = document.createElement("img");
              img.src = src;
              img.alt = label;
              if (title) img.title = title;
              parent.appendChild(img);
            } else {
              parent.appendChild(document.createTextNode(label));
            }
          } else {
            const href = safeMarkdownHref(target, basePath);
            if (href) {
              const link = document.createElement("a");
              link.href = href;
              link.rel = "noreferrer";
              if (shouldOpenMarkdownLinkInNewWindow(href)) link.target = "_blank";
              if (title) link.title = title;
              appendMarkdownInline(link, label, basePath);
              parent.appendChild(link);
            } else {
              parent.appendChild(document.createTextNode(label));
            }
          }
          index = targetEnd + 1;
          continue;
        }
      }
    }

    const strongToken = rest.startsWith("**") ? "**" : rest.startsWith("__") ? "__" : "";
    if (strongToken) {
      const close = text.indexOf(strongToken, index + 2);
      if (close > index + 2) {
        const strong = document.createElement("strong");
        appendMarkdownInline(strong, text.slice(index + 2, close), basePath);
        parent.appendChild(strong);
        index = close + 2;
        continue;
      }
    }

    if (rest.startsWith("~~")) {
      const close = text.indexOf("~~", index + 2);
      if (close > index + 2) {
        const deleted = document.createElement("del");
        appendMarkdownInline(deleted, text.slice(index + 2, close), basePath);
        parent.appendChild(deleted);
        index = close + 2;
        continue;
      }
    }

    const emphasisToken = rest[0] === "*" || rest[0] === "_" ? rest[0] : "";
    if (emphasisToken) {
      const close = text.indexOf(emphasisToken, index + 1);
      if (close > index + 1) {
        const emphasis = document.createElement("em");
        appendMarkdownInline(emphasis, text.slice(index + 1, close), basePath);
        parent.appendChild(emphasis);
        index = close + 1;
        continue;
      }
    }

    if (rest.startsWith("<")) {
      const close = text.indexOf(">", index + 1);
      if (close > index + 1) {
        const target = text.slice(index + 1, close);
        const href = safeMarkdownAutolink(target);
        if (href) {
          const link = document.createElement("a");
          link.href = href;
          link.rel = "noreferrer";
          if (shouldOpenMarkdownLinkInNewWindow(href)) link.target = "_blank";
          link.textContent = target;
          parent.appendChild(link);
          index = close + 1;
          continue;
        }
      }
    }

    const nextSpecial = text.slice(index + 1).search(/[\\`!\[*_~<\n]/);
    appendTextUntil(nextSpecial === -1 ? text.length : index + 1 + nextSpecial);
  }
}

function appendMarkdownParagraph(parent, text, basePath) {
  const paragraph = document.createElement("p");
  appendMarkdownInline(paragraph, text, basePath);
  parent.appendChild(paragraph);
}

function renderMarkdownCodeBlock(parent, codeText, info = "") {
  const pre = document.createElement("pre");
  const code = document.createElement("code");
  const language = info.trim().split(/\s+/)[0];
  if (language) code.dataset.language = language;
  code.textContent = codeText.replace(/\n$/, "");
  pre.appendChild(code);
  parent.appendChild(pre);
}

function renderMarkdownTable(parent, lines, start, end, basePath) {
  const headers = splitMarkdownTableRow(lines[start]);
  const alignments = markdownTableAlignments(lines[start + 1]) || [];
  const tableWrap = document.createElement("div");
  tableWrap.className = "markdown-table-wrap";
  const table = document.createElement("table");
  const thead = document.createElement("thead");
  const headerRow = document.createElement("tr");

  headers.forEach((header, cellIndex) => {
    const th = document.createElement("th");
    th.style.textAlign = alignments[cellIndex] || "left";
    appendMarkdownInline(th, header, basePath);
    headerRow.appendChild(th);
  });

  thead.appendChild(headerRow);
  table.appendChild(thead);

  const tbody = document.createElement("tbody");
  let index = start + 2;
  while (index < end && lines[index].includes("|") && !isBlankMarkdownLine(lines[index])) {
    const row = document.createElement("tr");
    const cells = splitMarkdownTableRow(lines[index]);
    headers.forEach((_, cellIndex) => {
      const td = document.createElement("td");
      td.style.textAlign = alignments[cellIndex] || "left";
      appendMarkdownInline(td, cells[cellIndex] || "", basePath);
      row.appendChild(td);
    });
    tbody.appendChild(row);
    index += 1;
  }

  table.appendChild(tbody);
  tableWrap.appendChild(table);
  parent.appendChild(tableWrap);
  return index;
}

function renderMarkdownList(parent, lines, start, end, basePath) {
  const first = markdownListItem(lines[start]);
  const list = document.createElement(first.ordered ? "ol" : "ul");
  let index = start;

  if (first.ordered) {
    const startNumber = Number.parseInt(first.marker, 10);
    if (Number.isFinite(startNumber) && startNumber !== 1) {
      list.start = startNumber;
    }
  }

  while (index < end) {
    const item = markdownListItem(lines[index]);
    if (!item || item.indent !== first.indent || item.ordered !== first.ordered) break;

    const li = document.createElement("li");
    const itemLines = [item.content];
    index += 1;

    while (index < end) {
      const nextItem = markdownListItem(lines[index]);
      if (nextItem && nextItem.indent === first.indent) break;
      if (nextItem && nextItem.indent < first.indent) break;
      if (!isBlankMarkdownLine(lines[index]) && lineIndent(lines[index]) < first.indent + 2) break;
      itemLines.push(lines[index].slice(Math.min(lines[index].length, first.indent + 2)));
      index += 1;
    }

    const taskMatch = itemLines[0].match(/^\[([ xX])\]\s+(.*)$/);
    if (taskMatch) {
      li.className = "markdown-task";
      const label = document.createElement("label");
      const checkbox = document.createElement("input");
      checkbox.type = "checkbox";
      checkbox.disabled = true;
      checkbox.checked = taskMatch[1].toLowerCase() === "x";
      const span = document.createElement("span");
      appendMarkdownInline(span, taskMatch[2], basePath);
      label.append(checkbox, span);
      li.appendChild(label);
      renderMarkdownBlocks(li, itemLines.slice(1).join("\n"), basePath);
    } else {
      renderMarkdownBlocks(li, itemLines.join("\n"), basePath);
    }

    list.appendChild(li);
  }

  parent.appendChild(list);
  return index;
}

function renderMarkdownBlocks(parent, source, basePath) {
  const lines = source.replace(/\r\n?/g, "\n").split("\n");
  let index = 0;
  const end = lines.length;

  while (index < end) {
    const line = lines[index];

    if (isBlankMarkdownLine(line)) {
      index += 1;
      continue;
    }

    const fence = isMarkdownFence(line);
    if (fence) {
      const fenceToken = fence[1][0];
      const fenceLength = fence[1].length;
      const info = fence[2] || "";
      const codeLines = [];
      index += 1;
      while (index < end) {
        const closing = lines[index].match(/^\s{0,3}(`{3,}|~{3,})\s*$/);
        if (closing && closing[1][0] === fenceToken && closing[1].length >= fenceLength) {
          index += 1;
          break;
        }
        codeLines.push(lines[index]);
        index += 1;
      }
      renderMarkdownCodeBlock(parent, codeLines.join("\n"), info);
      continue;
    }

    const heading = isMarkdownHeading(line);
    if (heading) {
      const level = heading[1].length;
      const element = document.createElement(`h${level}`);
      element.id = markdownHeadingId(heading[2]);
      appendMarkdownInline(element, heading[2], basePath);
      parent.appendChild(element);
      index += 1;
      continue;
    }

    if (isMarkdownRule(line)) {
      parent.appendChild(document.createElement("hr"));
      index += 1;
      continue;
    }

    if (/^\s{0,3}>/.test(line)) {
      const quoteLines = [];
      while (index < end && (/^\s{0,3}>/.test(lines[index]) || isBlankMarkdownLine(lines[index]))) {
        quoteLines.push(lines[index].replace(/^\s{0,3}>\s?/, ""));
        index += 1;
      }
      const blockquote = document.createElement("blockquote");
      renderMarkdownBlocks(blockquote, quoteLines.join("\n"), basePath);
      parent.appendChild(blockquote);
      continue;
    }

    if (isMarkdownTable(lines, index, end)) {
      index = renderMarkdownTable(parent, lines, index, end, basePath);
      continue;
    }

    if (markdownListItem(line)) {
      index = renderMarkdownList(parent, lines, index, end, basePath);
      continue;
    }

    if (lineIndent(line) >= 4) {
      const codeLines = [];
      while (index < end && (lineIndent(lines[index]) >= 4 || isBlankMarkdownLine(lines[index]))) {
        codeLines.push(lines[index].slice(4));
        index += 1;
      }
      renderMarkdownCodeBlock(parent, codeLines.join("\n"));
      continue;
    }

    const paragraphLines = [line.trim()];
    index += 1;
    while (index < end && !isMarkdownBlockStart(lines, index, end)) {
      paragraphLines.push(lines[index].trim());
      index += 1;
    }
    appendMarkdownParagraph(parent, paragraphLines.join("\n"), basePath);
  }
}

function renderMarkdownPreview(data, target = previewBody) {
  target.innerHTML = "";
  const article = document.createElement("article");
  article.className = "markdown-preview";
  const previousHeadingIds = markdownHeadingIds;
  markdownHeadingIds = new Map();
  try {
    renderMarkdownBlocks(article, data.text || "", data.path || "/");
  } finally {
    markdownHeadingIds = previousHeadingIds;
  }

  if (data.truncated) {
    const note = document.createElement("p");
    note.className = "markdown-truncated-note";
    note.textContent = "[truncated at 1 MB]";
    article.appendChild(note);
  }

  target.appendChild(article);
}

function renderTextEditor(data) {
  state.editMode = true;
  previewBody.innerHTML = "";
  const editor = document.createElement("textarea");
  editor.className = "editor-textarea";
  editor.spellcheck = false;
  editor.value = data.text || "";
  previewBody.appendChild(editor);
  updateSelectedMeta(data, " | editing");
  updateActionState();
  editor.focus();
}

function currentEditorText() {
  return previewBody.querySelector(".editor-textarea")?.value ?? "";
}

function selectedFloatingPreviewData() {
  if (!state.previewData) return null;
  const data = { ...state.previewData };
  if (state.editMode && data.type === "text") {
    data.text = currentEditorText();
  }
  return data;
}

function hasUnsavedEdit() {
  return state.editMode && currentEditorText() !== (state.previewData?.text || "");
}

function confirmDiscardEdit() {
  return !hasUnsavedEdit() || window.confirm("Discard unsaved changes?");
}

function showNoSelection() {
  invalidatePreviewRequest();
  setSelection([]);
  state.previewData = null;
  state.editMode = false;
  selectedName.textContent = state.cwd;
  selectedMeta.textContent = "";
  setLinks(state.cwd, false);
  setPreviewMessage("No file selected");
  renderRows();
}

function visibleRangePaths(startPath, endPath) {
  const startIndex = state.visibleEntries.findIndex((entry) => entry.path === startPath);
  const endIndex = state.visibleEntries.findIndex((entry) => entry.path === endPath);
  if (startIndex === -1 || endIndex === -1) return endPath ? [endPath] : [];

  const [from, to] =
    startIndex <= endIndex ? [startIndex, endIndex] : [endIndex, startIndex];
  return state.visibleEntries.slice(from, to + 1).map((entry) => entry.path);
}

function mergeSelectionPaths(basePaths, rangePaths, mode) {
  if (mode === "replace") return rangePaths;

  const nextPaths = new Set(basePaths);
  if (mode === "add") {
    for (const path of rangePaths) nextPaths.add(path);
  } else if (mode === "remove") {
    for (const path of rangePaths) nextPaths.delete(path);
  }
  return Array.from(nextPaths);
}

function selectionFocusPath(paths, preferredPath = null) {
  if (preferredPath && paths.includes(preferredPath)) return preferredPath;
  return paths[paths.length - 1] || null;
}

function rowPointerTime() {
  return window.performance?.now?.() ?? Date.now();
}

function isPlainPrimaryPointer(event) {
  return (
    event.button === 0 &&
    !event.shiftKey &&
    !event.ctrlKey &&
    !event.metaKey &&
    !event.altKey
  );
}

function isRowOpenDoubleClick(event, entry) {
  if (!entry.navigable || !isPlainPrimaryPointer(event)) return false;
  if (event.detail >= 2) return true;

  if (!rowOpenCandidate || rowOpenCandidate.path !== entry.path) return false;

  const elapsed = rowPointerTime() - rowOpenCandidate.time;
  const distance = Math.hypot(
    event.clientX - rowOpenCandidate.clientX,
    event.clientY - rowOpenCandidate.clientY
  );
  return (
    elapsed <= ROW_OPEN_DOUBLE_CLICK_MS &&
    distance <= ROW_OPEN_DOUBLE_CLICK_DISTANCE
  );
}

function rememberRowOpenCandidate(event, entry) {
  if (!entry.navigable || !isPlainPrimaryPointer(event)) {
    rowOpenCandidate = null;
    return;
  }

  rowOpenCandidate = {
    path: entry.path,
    time: rowPointerTime(),
    clientX: event.clientX,
    clientY: event.clientY,
  };
}

function selectSpecialEntry(entry, anchorPath = entry.path) {
  invalidatePreviewRequest();
  setSelection([entry.path], entry.path, anchorPath);
  state.previewData = null;
  state.editMode = false;
  selectedName.textContent = entry.name;
  selectedMeta.textContent = `${entry.path} | ${entry.kind} | ${entry.mode}`;
  setLinks(entry.path, false);
  setPreviewMessage("Special file selected");
  renderRows();
}

async function selectEntriesByPath(paths, options = {}) {
  const uniquePaths = Array.from(new Set(paths)).filter(Boolean);
  const focusPath = selectionFocusPath(uniquePaths, options.focusPath || null);
  const anchorPath = options.anchorPath || focusPath;

  if (!canApplySelection(uniquePaths, focusPath)) return false;

  if (!uniquePaths.length) {
    showNoSelection();
    return true;
  }

  if (uniquePaths.length > 1) {
    invalidatePreviewRequest();
    setSelection(uniquePaths, focusPath, anchorPath);
    state.previewData = null;
    state.editMode = false;
    const entries = selectedEntries();
    selectedName.textContent = `${describeCount(entries.length, "item")} selected`;
    selectedMeta.textContent = selectedEntriesSummary(entries);
    setLinks(state.cwd, false);
    setPreviewMessage(`${describeCount(entries.length, "item")} selected`);
    renderRows();
    return true;
  }

  const [path] = uniquePaths;
  const entry = state.entries.find((candidate) => candidate.path === path);
  if (!entry) return false;

  const canReuseSelection =
    !state.editMode &&
    isSameSelection([path], path) &&
    (entry.navigable ||
      (entry.kind !== "file" && entry.kind !== "symlink") ||
      state.previewData?.path === entry.path);

  if (canReuseSelection) {
    setSelection([path], path, anchorPath);
    renderRows();
    if (options.editAfterPreview && state.previewData?.type === "text" && canEditSelected()) {
      renderTextEditor(state.previewData);
    }
    return true;
  }

  if (entry.navigable) {
    previewDirectory(entry, anchorPath);
    return true;
  }

  if (entry.kind === "file" || entry.kind === "symlink") {
    const preview = await previewFile(entry, anchorPath);
    if (options.editAfterPreview && preview?.type === "text" && canEditSelected()) {
      renderTextEditor(preview);
    }
    return true;
  }

  selectSpecialEntry(entry, anchorPath);
  return true;
}

function updateDragSelection(entry) {
  if (!rowSelectionDrag) return;
  const rangePaths = visibleRangePaths(rowSelectionDrag.anchorPath, entry.path);
  const nextPaths = mergeSelectionPaths(
    rowSelectionDrag.basePaths,
    rangePaths,
    rowSelectionDrag.mode
  );
  selectEntriesByPath(nextPaths, {
    focusPath: selectionFocusPath(nextPaths, entry.path),
    anchorPath: rowSelectionDrag.anchorPath,
  });
}

function finishRowSelectionDrag(event) {
  if (!rowSelectionDrag) return;
  if (
    event?.pointerId !== undefined &&
    rowSelectionDrag.pointerId !== undefined &&
    event.pointerId !== rowSelectionDrag.pointerId
  ) {
    return;
  }
  rowSelectionDrag = null;
  document.body.classList.remove("is-selecting-rows");
}

function handleRowPointerDown(event, entry) {
  if (event.button !== 0) return;

  if (isRowOpenDoubleClick(event, entry)) {
    event.preventDefault();
    rowOpenCandidate = null;
    finishRowSelectionDrag(event);
    loadDirectory(entry.path);
    return;
  }

  event.preventDefault();
  event.currentTarget.focus();

  const anchorPath =
    event.shiftKey && (state.selectionAnchorPath || state.selectedPath)
      ? state.selectionAnchorPath || state.selectedPath
      : entry.path;

  let mode = "replace";
  let basePaths = [];
  if (event.ctrlKey || event.metaKey) {
    mode = isEntrySelected(entry.path) ? "remove" : "add";
    basePaths = Array.from(state.selectedPaths);
  } else if (event.shiftKey) {
    basePaths = [];
  }

  rowSelectionDrag = {
    pointerId: event.pointerId,
    anchorPath,
    basePaths,
    mode,
  };
  document.body.classList.add("is-selecting-rows");
  updateDragSelection(entry);
  rememberRowOpenCandidate(event, entry);
}

function handleRowPointerEnter(event, entry) {
  if (!rowSelectionDrag || !(event.buttons & 1)) return;
  if (
    event.pointerId !== undefined &&
    rowSelectionDrag.pointerId !== undefined &&
    event.pointerId !== rowSelectionDrag.pointerId
  ) {
    return;
  }
  updateDragSelection(entry);
}

function renderBreadcrumbs() {
  if (!breadcrumbs) return;
  breadcrumbs.innerHTML = "";
  const rootButton = document.createElement("button");
  rootButton.className = "crumb";
  rootButton.type = "button";
  rootButton.textContent = "/";
  rootButton.addEventListener("click", () => loadDirectory("/"));
  breadcrumbs.appendChild(rootButton);

  const parts = state.cwd.split("/").filter(Boolean);
  let current = "";
  for (const part of parts) {
    current += `/${part}`;
    const sep = document.createElement("span");
    sep.className = "crumb-sep";
    sep.textContent = "/";
    breadcrumbs.appendChild(sep);

    const button = document.createElement("button");
    button.className = "crumb";
    button.type = "button";
    button.textContent = part;
    button.title = current;
    button.addEventListener("click", () => loadDirectory(current));
    breadcrumbs.appendChild(button);
  }
}

function renderRows() {
  const filter = filterInput.value.trim().toLowerCase();
  const rows = filter
    ? state.entries.filter((entry) => entry.name.toLowerCase().includes(filter))
    : state.entries;

  state.visibleEntries = rows;
  fileRows.innerHTML = "";
  for (const entry of rows) {
    const tr = document.createElement("tr");
    tr.className = "file-row";
    if (isEntrySelected(entry.path)) tr.classList.add("selected");
    tr.tabIndex = 0;

    const nameCell = document.createElement("td");
    const nameWrap = document.createElement("div");
    nameWrap.className = "file-name";

    const icon = createFileIcon(entry);

    const text = document.createElement("span");
    text.className = "name-text";
    text.textContent = entry.name;
    text.title = entry.path;

    nameWrap.append(icon, text);
    nameCell.appendChild(nameWrap);

    const sizeCell = document.createElement("td");
    sizeCell.textContent = formatSize(entry.size, entry.kind);

    const mtimeCell = document.createElement("td");
    mtimeCell.textContent = formatDate(entry.mtime);

    const modeCell = document.createElement("td");
    modeCell.textContent = entry.mode;

    tr.append(nameCell, sizeCell, mtimeCell, modeCell);
    tr.addEventListener("pointerdown", (event) => handleRowPointerDown(event, entry));
    tr.addEventListener("pointerenter", (event) => handleRowPointerEnter(event, entry));
    tr.addEventListener("keydown", (event) => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        selectEntriesByPath([entry.path], {
          focusPath: entry.path,
          anchorPath: entry.path,
        });
      }
    });
    fileRows.appendChild(tr);
  }

  const count = `${rows.length}/${state.entries.length}`;
  listStatus.textContent = state.entries.length
    ? `${count} entries`
    : "0 entries";
}

function renderMetadata(data) {
  const grid = document.createElement("div");
  grid.className = "meta-grid";
  const rows = [
    ["Path", data.path],
    ["MIME", data.mime || ""],
    ["Size", formatSize(data.size, "file")],
    ["Modified", formatDate(data.mtime)],
    ["Mode", data.mode],
    ["UID/GID", `${data.uid}/${data.gid}`],
  ];
  for (const [label, value] of rows) {
    const key = document.createElement("div");
    key.textContent = label;
    const val = document.createElement("div");
    val.textContent = value;
    grid.append(key, val);
  }
  return grid;
}

function renderMediaPreview(entry, data, target = previewBody) {
  const url = apiUrl("/api/raw", entry.path);
  target.innerHTML = "";

  if (data.mime?.startsWith("image/")) {
    const wrap = document.createElement("div");
    wrap.className = "media-preview";
    const img = document.createElement("img");
    img.src = url;
    img.alt = entry.name;
    wrap.appendChild(img);
    target.appendChild(wrap);
    return true;
  }

  if (data.mime === "application/pdf") {
    const iframe = document.createElement("iframe");
    iframe.className = "pdf-preview";
    iframe.src = url;
    target.appendChild(iframe);
    return true;
  }

  if (data.mime?.startsWith("video/")) {
    const wrap = document.createElement("div");
    wrap.className = "media-preview";
    const video = document.createElement("video");
    video.src = url;
    video.controls = true;
    wrap.appendChild(video);
    target.appendChild(wrap);
    return true;
  }

  if (data.mime?.startsWith("audio/")) {
    const wrap = document.createElement("div");
    wrap.className = "media-preview";
    const audio = document.createElement("audio");
    audio.src = url;
    audio.controls = true;
    wrap.appendChild(audio);
    target.appendChild(wrap);
    return true;
  }

  return false;
}

function renderBinaryPreview(data, target = previewBody) {
  target.innerHTML = "";
  const wrap = document.createElement("div");
  wrap.className = "binary-state";
  wrap.appendChild(renderMetadata(data));
  target.appendChild(wrap);
}

function renderPreviewContent(entry, data, target = previewBody) {
  if (renderMediaPreview(entry, data, target)) return;

  if (data.type === "text") {
    if (isMarkdownPreview(data)) {
      renderMarkdownPreview(data, target);
    } else {
      renderTextPreview(data, target);
    }
  } else {
    renderBinaryPreview(data, target);
  }
}

function clamp(value, min, max) {
  if (max < min) return min;
  return Math.min(Math.max(value, min), max);
}

function isWidePaneLayout() {
  return window.matchMedia("(min-width: 1024px)").matches;
}

function readStoredBrowserPaneWidth() {
  try {
    const value = Number(localStorage.getItem(BROWSER_PANE_WIDTH_KEY));
    return Number.isFinite(value) && value > 0 ? value : null;
  } catch {
    return null;
  }
}

function storeBrowserPaneWidth(width) {
  try {
    localStorage.setItem(BROWSER_PANE_WIDTH_KEY, String(Math.round(width)));
  } catch {
    // Ignore storage failures; resizing should still work for this page load.
  }
}

function paneResizeMetrics() {
  const rect = workspace.getBoundingClientRect();
  const styles = getComputedStyle(workspace);
  const paddingLeft = parseFloat(styles.paddingLeft) || 0;
  const paddingRight = parseFloat(styles.paddingRight) || 0;
  const resizerWidth = paneResizer.getBoundingClientRect().width || 0;
  const contentWidth = Math.max(0, rect.width - paddingLeft - paddingRight);
  const availableForPanes = Math.max(0, contentWidth - resizerWidth);
  const maxLeft = Math.max(0, availableForPanes - MIN_PREVIEW_PANE_WIDTH);
  const minLeft = Math.min(MIN_BROWSER_PANE_WIDTH, maxLeft);

  return {
    contentLeft: rect.left + paddingLeft,
    minLeft,
    maxLeft,
  };
}

function updatePaneResizerValue(width, metrics = paneResizeMetrics()) {
  if (!paneResizer) return;
  const roundedWidth = Math.round(width);
  paneResizer.setAttribute("aria-valuemin", String(Math.round(metrics.minLeft)));
  paneResizer.setAttribute("aria-valuemax", String(Math.round(metrics.maxLeft)));
  paneResizer.setAttribute("aria-valuenow", String(roundedWidth));
  paneResizer.setAttribute("aria-valuetext", `${roundedWidth}px`);
}

function updatePaneResizerValueFromLayout() {
  if (!browserPane || !paneResizer || !workspace || !isWidePaneLayout()) return;
  updatePaneResizerValue(browserPane.getBoundingClientRect().width);
}

function applyBrowserPaneWidth(width) {
  if (!workspace || !paneResizer || !isWidePaneLayout()) return null;
  const metrics = paneResizeMetrics();
  const clampedWidth = clamp(width, metrics.minLeft, metrics.maxLeft);
  workspace.style.setProperty("--browser-pane-width", `${Math.round(clampedWidth)}px`);
  activeBrowserPaneWidth = clampedWidth;
  updatePaneResizerValue(clampedWidth, metrics);
  return clampedWidth;
}

function rememberBrowserPaneWidth(width) {
  if (!Number.isFinite(width)) return;
  preferredBrowserPaneWidth = width;
  storeBrowserPaneWidth(width);
}

function restoreBrowserPaneWidth() {
  if (!workspace || !paneResizer || !browserPane) return;
  const storedWidth = readStoredBrowserPaneWidth();
  if (storedWidth) {
    preferredBrowserPaneWidth = storedWidth;
    applyBrowserPaneWidth(storedWidth);
  } else {
    updatePaneResizerValueFromLayout();
  }
}

function syncBrowserPaneWidthAfterResize() {
  if (!workspace || !paneResizer || !browserPane || !isWidePaneLayout()) return;
  if (preferredBrowserPaneWidth !== null) {
    applyBrowserPaneWidth(preferredBrowserPaneWidth);
  } else {
    updatePaneResizerValueFromLayout();
  }
}

function resizeBrowserPaneFromPointer(event) {
  if (!paneResizeDrag) return null;
  const metrics = paneResizeMetrics();
  return applyBrowserPaneWidth(
    event.clientX - metrics.contentLeft - paneResizeDrag.offsetX
  );
}

function setupPaneResizer() {
  if (!workspace || !browserPane || !paneResizer) return;

  paneResizer.addEventListener("pointerdown", (event) => {
    if (event.button !== 0 || !isWidePaneLayout()) return;
    paneResizeDrag = {
      pointerId: event.pointerId,
      offsetX: event.clientX - paneResizer.getBoundingClientRect().left,
    };
    paneResizer.setPointerCapture(event.pointerId);
    document.body.classList.add("is-resizing-panes");
    closeActionMenu();
    resizeBrowserPaneFromPointer(event);
    event.preventDefault();
  });

  paneResizer.addEventListener("pointermove", (event) => {
    if (!paneResizeDrag || event.pointerId !== paneResizeDrag.pointerId) return;
    resizeBrowserPaneFromPointer(event);
    event.preventDefault();
  });

  const stopPaneResize = (event) => {
    if (!paneResizeDrag || event.pointerId !== paneResizeDrag.pointerId) return;
    const width =
      event.type === "pointerup"
        ? resizeBrowserPaneFromPointer(event) ?? activeBrowserPaneWidth
        : activeBrowserPaneWidth;
    paneResizeDrag = null;
    document.body.classList.remove("is-resizing-panes");
    if (paneResizer.hasPointerCapture(event.pointerId)) {
      paneResizer.releasePointerCapture(event.pointerId);
    }
    rememberBrowserPaneWidth(width);
  };

  paneResizer.addEventListener("pointerup", stopPaneResize);
  paneResizer.addEventListener("pointercancel", stopPaneResize);

  paneResizer.addEventListener("keydown", (event) => {
    if (!isWidePaneLayout()) return;
    const metrics = paneResizeMetrics();
    const currentWidth = activeBrowserPaneWidth ?? browserPane.getBoundingClientRect().width;
    const step = event.shiftKey ? PANE_RESIZER_STEP * 4 : PANE_RESIZER_STEP;
    let nextWidth = null;

    if (event.key === "ArrowLeft") {
      nextWidth = currentWidth - step;
    } else if (event.key === "ArrowRight") {
      nextWidth = currentWidth + step;
    } else if (event.key === "Home") {
      nextWidth = metrics.minLeft;
    } else if (event.key === "End") {
      nextWidth = metrics.maxLeft;
    } else {
      return;
    }

    const width = applyBrowserPaneWidth(nextWidth);
    rememberBrowserPaneWidth(width);
    event.preventDefault();
  });

  restoreBrowserPaneWidth();
}

function floatingPreviewMeta(data) {
  return `${data.path} | ${formatSize(data.size, "file")} | ${data.mode} | ${data.mime}`;
}

function floatingWindowRect(windowId) {
  const margin = 16;
  const viewportWidth = document.documentElement.clientWidth || window.innerWidth;
  const viewportHeight = document.documentElement.clientHeight || window.innerHeight;
  const availableWidth = Math.max(260, viewportWidth - margin * 2);
  const availableHeight = Math.max(260, viewportHeight - margin * 2);
  const width = Math.min(780, availableWidth, Math.max(360, Math.floor(viewportWidth * 0.58)));
  const height = Math.min(640, availableHeight, Math.max(300, Math.floor(viewportHeight * 0.68)));
  const offset = ((windowId - 1) % 8) * 30;

  return {
    left: clamp(96 + offset, margin, viewportWidth - width - margin),
    top: clamp(92 + offset, margin, viewportHeight - height - margin),
    width,
    height,
  };
}

function bringFloatingWindowToFront(windowEl) {
  state.floatingZIndex += 1;
  windowEl.style.zIndex = String(state.floatingZIndex);
}

function closeFloatingWindow(windowId) {
  const previewWindow = state.floatingWindows.get(windowId);
  if (!previewWindow) return;
  previewWindow.element.remove();
  state.floatingWindows.delete(windowId);
}

function makeFloatingWindowDraggable(windowEl, handle) {
  let drag = null;

  handle.addEventListener("pointerdown", (event) => {
    const target = event.target instanceof Element ? event.target : null;
    if (event.button !== 0 || target?.closest("a, button")) return;
    const rect = windowEl.getBoundingClientRect();
    drag = {
      pointerId: event.pointerId,
      offsetX: event.clientX - rect.left,
      offsetY: event.clientY - rect.top,
      width: rect.width,
      height: rect.height,
    };
    bringFloatingWindowToFront(windowEl);
    handle.setPointerCapture(event.pointerId);
    event.preventDefault();
  });

  handle.addEventListener("pointermove", (event) => {
    if (!drag || event.pointerId !== drag.pointerId) return;
    const viewportWidth = document.documentElement.clientWidth || window.innerWidth;
    const viewportHeight = document.documentElement.clientHeight || window.innerHeight;
    const maxLeft = Math.max(0, viewportWidth - drag.width);
    const maxTop = Math.max(0, viewportHeight - 48);
    windowEl.style.left = `${clamp(event.clientX - drag.offsetX, 0, maxLeft)}px`;
    windowEl.style.top = `${clamp(event.clientY - drag.offsetY, 0, maxTop)}px`;
  });

  const stopDrag = (event) => {
    if (!drag || event.pointerId !== drag.pointerId) return;
    drag = null;
    if (handle.hasPointerCapture(event.pointerId)) {
      handle.releasePointerCapture(event.pointerId);
    }
  };

  handle.addEventListener("pointerup", stopDrag);
  handle.addEventListener("pointercancel", stopDrag);
}

function createFloatingPreviewWindow(entry) {
  const windowId = state.nextFloatingId;
  state.nextFloatingId += 1;

  const rect = floatingWindowRect(windowId);
  const windowEl = document.createElement("section");
  windowEl.className = "floating-window";
  windowEl.setAttribute("role", "dialog");
  windowEl.setAttribute("aria-label", `Floating preview: ${entry.name}`);
  windowEl.style.left = `${rect.left}px`;
  windowEl.style.top = `${rect.top}px`;
  windowEl.style.width = `${rect.width}px`;
  windowEl.style.height = `${rect.height}px`;

  const header = document.createElement("div");
  header.className = "floating-head";

  const title = document.createElement("div");
  title.className = "floating-title";

  const name = document.createElement("div");
  name.className = "floating-name";
  name.textContent = entry.name;
  name.title = entry.path;

  const meta = document.createElement("div");
  meta.className = "floating-meta";
  meta.textContent = entry.path;

  title.append(name, meta);

  const actions = document.createElement("div");
  actions.className = "floating-actions";

  const raw = document.createElement("a");
  raw.className = "button-like button-secondary floating-action";
  raw.href = apiUrl("/api/raw", entry.path);
  raw.target = "_blank";
  raw.rel = "noreferrer";
  raw.textContent = "Raw";

  const download = document.createElement("a");
  download.className = "button-like button-primary floating-action";
  download.href = apiUrl("/api/download", entry.path);
  download.textContent = "Download";

  const close = document.createElement("button");
  close.className = "button-secondary floating-action";
  close.type = "button";
  close.textContent = "Close";
  close.addEventListener("click", () => closeFloatingWindow(windowId));

  actions.append(raw, download, close);
  header.append(title, actions);

  const body = document.createElement("div");
  body.className = "floating-body";
  renderPreviewMessage(body, "Loading");

  windowEl.append(header, body);
  windowEl.addEventListener("pointerdown", () => bringFloatingWindowToFront(windowEl));
  makeFloatingWindowDraggable(windowEl, header);

  floatingLayer.appendChild(windowEl);
  bringFloatingWindowToFront(windowEl);

  const previewWindow = { element: windowEl, body, meta, path: entry.path };
  state.floatingWindows.set(windowId, previewWindow);
  return previewWindow;
}

async function openFloatingPreview(entry = state.selectedEntry, previewData = state.previewData) {
  if (!entry || !["file", "symlink"].includes(entry.kind)) return;

  const previewWindow = createFloatingPreviewWindow(entry);
  let data = previewData?.path === entry.path ? { ...previewData } : null;

  try {
    if (!data) {
      const response = await fetch(apiUrl("/api/preview", entry.path));
      data = await response.json();
      if (!response.ok) throw new Error(data.error || response.statusText);
    }

    previewWindow.meta.textContent = floatingPreviewMeta(data);
    renderPreviewContent(entry, data, previewWindow.body);
    listStatus.textContent = `Opened floating preview for ${entry.name}`;
  } catch (error) {
    renderPreviewMessage(previewWindow.body, error.message, "error-state");
    listStatus.textContent = error.message;
  }
}

async function previewFile(entry, anchorPath = entry.path) {
  const requestId = invalidatePreviewRequest();
  setSelection([entry.path], entry.path, anchorPath);
  state.previewData = null;
  state.editMode = false;
  selectedName.textContent = entry.name;
  selectedMeta.textContent = `${entry.path} | ${formatSize(entry.size, entry.kind)} | ${entry.mode}`;
  setLinks(entry.path, true);
  setPreviewMessage("Loading");
  renderRows();

  try {
    const response = await fetch(apiUrl("/api/preview", entry.path));
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || response.statusText);
    if (
      requestId !== state.previewRequestId ||
      !hasSingleSelectedEntry() ||
      state.selectedPath !== entry.path
    ) {
      return null;
    }

    state.previewData = data;
    updateSelectedEntryFromPreview(data);
    updateSelectedMeta(data);
    renderPreviewContent(entry, data);
    updateActionState();
    return data;
  } catch (error) {
    if (requestId !== state.previewRequestId || state.selectedPath !== entry.path) {
      return null;
    }
    state.previewData = null;
    state.editMode = false;
    setPreviewMessage(error.message, "error-state");
    return null;
  }
}

function previewDirectory(entry, anchorPath = entry.path) {
  invalidatePreviewRequest();
  setSelection([entry.path], entry.path, anchorPath);
  state.previewData = null;
  state.editMode = false;
  selectedName.textContent = entry.name;
  selectedMeta.textContent = `${entry.path} | ${entry.mode}`;
  setLinks(entry.path, { raw: false, download: true, downloadLabel: "Download ZIP" });
  setPreviewMessage("Directory selected");
  renderRows();
}

function activateEntry(entry, options = {}) {
  selectEntriesByPath([entry.path], {
    focusPath: entry.path,
    anchorPath: options.anchorPath || entry.path,
    editAfterPreview: options.editAfterPreview || false,
  });
}

async function updateDiskUsage(path) {
  diskStatus.textContent = "Disk usage loading";
  try {
    const response = await fetch(apiUrl("/api/disk-usage", path));
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || response.statusText);
    if (state.cwd !== data.path) return;
    diskStatus.textContent =
      `Disk ${data.path}: ${formatSize(data.used, "file")} used / ` +
      `${formatSize(data.total, "file")} total (${formatDiskPercent(data.percentUsed)}), ` +
      `${formatSize(data.free, "file")} free`;
  } catch (error) {
    diskStatus.textContent = `Disk usage unavailable: ${error.message}`;
  }
}

function renderDirectory(data) {
  state.cwd = data.path;
  saveCurrentPath(state.cwd);
  state.parent = data.parent;
  state.entries = data.entries;
  invalidatePreviewRequest();
  setSelection([]);
  state.previewData = null;
  state.editMode = false;
  if (pathInput) pathInput.value = state.cwd;
  selectedName.textContent = state.cwd;
  selectedMeta.textContent = "";
  setLinks(state.cwd, false);
  setPreviewMessage("No file selected");
  renderBreadcrumbs();
  renderRows();
  if (data.errors?.length) {
    listStatus.textContent += ` | ${data.errors.length} unreadable`;
  }
  updateDiskUsage(data.path);
}

async function loadDirectory(path, options = {}) {
  if (!options.skipDiscard && !confirmDiscardEdit()) return null;
  if (!options.keepUploadProgress) hideUploadProgress();
  listStatus.textContent = "Loading";
  try {
    const response = await fetch(apiUrl("/api/list", path));
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || response.statusText);
    renderDirectory(data);
    return data;
  } catch (error) {
    listStatus.textContent = error.message;
    setPreviewMessage(error.message, "error-state");
    if (options.fallbackToRoot && path !== "/") {
      return loadDirectory("/", { ...options, fallbackToRoot: false });
    }
    return null;
  }
}

function promptEntryName(message, emptyMessage) {
  const value = window.prompt(message);
  if (value === null) return null;
  const name = value.trim();
  if (!name) {
    listStatus.textContent = emptyMessage;
    return null;
  }
  return name;
}

function entryFromDirectoryData(data, path) {
  return data?.entries?.find((entry) => entry.path === path) || null;
}

async function selectEntryPath(path, data, editAfterPreview = false) {
  const entry = entryFromDirectoryData(data, path);
  if (!entry) return;
  await selectEntriesByPath([entry.path], {
    focusPath: entry.path,
    anchorPath: entry.path,
    editAfterPreview,
  });
}

async function createFolder() {
  if (!confirmDiscardEdit()) return;
  const name = promptEntryName("New folder name", "Folder name is required");
  if (!name) return;

  newFolderButton.disabled = true;
  try {
    const result = await postJson("/api/create-folder", {
      path: state.cwd,
      name,
    });
    clearFilterIfItHidesEntries([result.entry || { name }]);
    const data = await loadDirectory(state.cwd, { skipDiscard: true });
    await selectEntryPath(result.path, data);
    listStatus.textContent = `Created folder ${name}`;
  } catch (error) {
    listStatus.textContent = error.message;
  } finally {
    newFolderButton.disabled = false;
  }
}

async function createFile() {
  if (!confirmDiscardEdit()) return;
  const name = promptEntryName("New file name, including any extension", "File name is required");
  if (!name) return;

  newFileButton.disabled = true;
  try {
    const result = await postJson("/api/create-file", {
      path: state.cwd,
      name,
      text: "",
    });
    clearFilterIfItHidesEntries([result.entry || { name }]);
    const data = await loadDirectory(state.cwd, { skipDiscard: true });
    await selectEntryPath(result.path, data, true);
    listStatus.textContent = `Created file ${name}`;
  } catch (error) {
    listStatus.textContent = error.message;
  } finally {
    newFileButton.disabled = false;
  }
}

async function renameSelectedEntry() {
  if (!canManageSelected() || !confirmDiscardEdit()) return;
  const entry = state.selectedEntry;
  const value = window.prompt(`Rename "${entry.name}" to`, entry.name);
  if (value === null) return;
  const name = value.trim();
  if (!name) {
    listStatus.textContent = "New name is required";
    return;
  }

  renameButton.disabled = true;
  try {
    const result = await postJson("/api/rename", {
      path: entry.path,
      name,
    });
    clearFilterIfItHidesEntries([result.entry || { name }]);
    const data = await loadDirectory(result.parent || state.cwd, { skipDiscard: true });
    await selectEntryPath(result.path, data);
    listStatus.textContent = `Renamed ${entry.name} to ${result.entry?.name || name}`;
  } catch (error) {
    listStatus.textContent = error.message;
  } finally {
    updateActionState();
  }
}

async function moveSelectedEntry() {
  if (!canManageSelected() || !confirmDiscardEdit()) return;
  const entry = state.selectedEntry;
  const value = window.prompt(`Move "${entry.name}" to directory`, state.cwd);
  if (value === null) return;
  const directory = value.trim();
  if (!directory) {
    listStatus.textContent = "Target directory is required";
    return;
  }

  moveButton.disabled = true;
  try {
    const result = await postJson("/api/move", {
      path: entry.path,
      directory,
    });
    clearFilterIfItHidesEntries([result.entry || entry]);
    const data = await loadDirectory(result.targetDirectory || result.parent || state.cwd, {
      skipDiscard: true,
    });
    await selectEntryPath(result.path, data);
    listStatus.textContent = `Moved ${entry.name}`;
  } catch (error) {
    listStatus.textContent = error.message;
  } finally {
    updateActionState();
  }
}

function conflictMessage(conflicts) {
  const shown = conflicts.slice(0, 4).join(", ");
  const more = conflicts.length > 4 ? ` and ${conflicts.length - 4} more` : "";
  return `Overwrite ${describeCount(conflicts.length, "existing file")}? ${shown}${more}`;
}

function clearFilterIfItHidesEntries(entries) {
  const filter = filterInput.value.trim().toLowerCase();
  if (!filter || !entries?.length) return;
  const hidesEntry = entries.some((entry) => !entry.name.toLowerCase().includes(filter));
  if (hidesEntry) {
    filterInput.value = "";
  }
}

function clearFilterIfItHidesUploads(uploaded) {
  clearFilterIfItHidesEntries(uploaded);
}

function uploadPathForFile(file) {
  return file.webkitRelativePath || file.name;
}

function setUploadControlsDisabled(disabled) {
  uploadButton.disabled = disabled;
  uploadFolderButton.disabled = disabled;
  uploadInput.disabled = disabled;
  uploadFolderInput.disabled = disabled;
}

async function uploadFiles(fileList, overwrite = false) {
  const files = Array.from(fileList);
  if (!files.length) return;

  const formData = new FormData();
  formData.append("path", state.cwd);
  formData.append("overwrite", overwrite ? "true" : "false");
  for (const file of files) {
    formData.append("files", file, uploadPathForFile(file));
  }

  setUploadControlsDisabled(true);
  const uploadMessage = `Uploading ${describeCount(files.length, "file")}`;
  listStatus.textContent = uploadMessage;
  showUploadProgress(uploadMessage);

  try {
    const result = await postForm("/api/upload", formData, updateUploadProgress);
    setUploadProcessing("Saving complete. Refreshing file list", "Refreshing");
    clearFilterIfItHidesUploads(result.uploaded);
    const data = await loadDirectory(result.path || state.cwd, {
      skipDiscard: true,
      keepUploadProgress: true,
    });
    if (!data) {
      setUploadProcessing("Upload saved. Directory refresh failed", "Refresh");
      listStatus.textContent = "Upload saved, but the directory list did not refresh. Click Refresh.";
      return;
    }
    if (result.uploaded?.length === 1) {
      await selectEntryPath(result.uploaded[0].path, data);
    }
    finishUploadProgress("Upload complete");
    listStatus.textContent = `Uploaded ${describeCount(result.uploaded?.length || 0, "file")}`;
  } catch (error) {
    const conflicts = error.data?.conflicts || [];
    if (error.status === 409 && conflicts.length && !overwrite) {
      finishUploadProgress("Upload conflict");
      uploadProgressPercent.textContent = "Review";
      if (window.confirm(conflictMessage(conflicts))) {
        await uploadFiles(files, true);
        return;
      }
      hideUploadProgress();
      listStatus.textContent = "Upload cancelled";
    } else {
      uploadProgress.classList.remove("upload-progress-indeterminate");
      uploadProgressText.textContent = "Upload failed";
      uploadProgressPercent.textContent = "Error";
      listStatus.textContent = error.message;
    }
  } finally {
    setUploadControlsDisabled(false);
  }
}

function shouldIgnoreGlobalKeydown(event) {
  const target = event.target;
  return Boolean(
    target?.closest?.("input, textarea, select, option") || target?.isContentEditable
  );
}

async function deleteSelectedEntries() {
  if (!canDeleteSelected()) return;

  const entries = selectedEntries();
  const confirmation = window.prompt(deleteConfirmationMessage(entries));
  if (confirmation === null) return;

  const normalizedConfirmation = confirmation.trim().toLowerCase();
  if (normalizedConfirmation !== DELETE_CONFIRMATION) {
    listStatus.textContent = `Delete cancelled: type ${DELETE_CONFIRMATION} to confirm`;
    return;
  }

  deleteButton.disabled = true;
  try {
    const result = await postJson("/api/delete", {
      paths: entries.map((entry) => entry.path),
      confirmDelete: normalizedConfirmation,
    });
    await loadDirectory(result.parent || state.cwd);
    listStatus.textContent =
      entries.length === 1
        ? `Deleted ${entries[0].name}`
        : `Deleted ${describeCount(entries.length, "item")}`;
  } catch (error) {
    listStatus.textContent = error.message;
    updateActionState();
  }
}

pathForm?.addEventListener("submit", (event) => {
  event.preventDefault();
  loadDirectory(pathInput?.value.trim() || "/");
});

refreshButton?.addEventListener("click", () => loadDirectory(state.cwd));

upButton.addEventListener("click", () => {
  if (state.parent) loadDirectory(state.parent);
});

uploadButton.addEventListener("click", () => {
  if (!confirmDiscardEdit()) return;
  uploadInput.value = "";
  uploadInput.click();
});

uploadFolderButton.addEventListener("click", () => {
  if (!confirmDiscardEdit()) return;
  uploadFolderInput.value = "";
  uploadFolderInput.click();
});

uploadInput.addEventListener("change", () => {
  uploadFiles(uploadInput.files);
});

uploadFolderInput.addEventListener("change", () => {
  uploadFiles(uploadFolderInput.files);
});

newFolderButton.addEventListener("click", createFolder);

newFileButton.addEventListener("click", createFile);

filterInput.addEventListener("input", renderRows);

actionsMenuButton.addEventListener("click", (event) => {
  event.stopPropagation();
  if (isActionMenuOpen()) {
    closeActionMenu();
  } else {
    openActionMenuFromButton();
  }
});

previewPane.addEventListener("contextmenu", (event) => {
  if (event.shiftKey || shouldUseNativeContextMenu(event.target)) return;
  event.preventDefault();
  openActionMenu(event.clientX, event.clientY);
});

previewActionMenu.addEventListener(
  "click",
  (event) => {
    const item = event.target.closest(".menu-item");
    if (isActionMenuItemEnabled(item)) closeActionMenu();
  },
  true
);

previewActionMenu.addEventListener("click", (event) => {
  event.stopPropagation();
});

previewActionMenu.addEventListener("keydown", (event) => {
  const items = enabledActionMenuItems();
  if (!items.length) return;

  const currentIndex = items.indexOf(document.activeElement);
  let nextIndex = currentIndex;

  if (event.key === "ArrowDown") {
    nextIndex = currentIndex < 0 ? 0 : (currentIndex + 1) % items.length;
  } else if (event.key === "ArrowUp") {
    nextIndex =
      currentIndex < 0
        ? items.length - 1
        : (currentIndex - 1 + items.length) % items.length;
  } else if (event.key === "Home") {
    nextIndex = 0;
  } else if (event.key === "End") {
    nextIndex = items.length - 1;
  } else if (event.key === "Escape") {
    closeActionMenu();
    actionsMenuButton.focus();
    event.preventDefault();
    event.stopPropagation();
    return;
  } else {
    return;
  }

  items[nextIndex]?.focus();
  event.preventDefault();
});

document.addEventListener("click", closeActionMenu);
document.addEventListener("pointerup", finishRowSelectionDrag);
document.addEventListener("pointercancel", finishRowSelectionDrag);

window.addEventListener("resize", () => {
  closeActionMenu();
  syncBrowserPaneWidthAfterResize();
});

window.addEventListener("scroll", closeActionMenu, true);

rawLink.addEventListener("click", (event) => {
  if (!isActionMenuItemEnabled(rawLink)) {
    event.preventDefault();
  }
});

downloadLink.addEventListener("click", (event) => {
  if (!isActionMenuItemEnabled(downloadLink)) {
    event.preventDefault();
  }
});

floatButton.addEventListener("click", () => {
  if (canFloatSelected()) {
    openFloatingPreview(state.selectedEntry, selectedFloatingPreviewData());
  }
});

fullscreenButton.addEventListener("click", async () => {
  try {
    if (document.fullscreenElement) {
      await document.exitFullscreen();
    } else if (previewPane.requestFullscreen) {
      await previewPane.requestFullscreen();
    } else {
      state.fullscreenFallback = !state.fullscreenFallback;
      previewPane.classList.toggle("preview-fullscreen", state.fullscreenFallback);
      document.body.classList.toggle("has-preview-fullscreen", state.fullscreenFallback);
      updateActionState();
    }
  } catch (error) {
    listStatus.textContent = error.message;
  }
});

document.addEventListener("fullscreenchange", updateActionState);

editButton.addEventListener("click", () => {
  if (!canEditSelected()) return;
  renderTextEditor(state.previewData);
});

renameButton.addEventListener("click", renameSelectedEntry);

moveButton.addEventListener("click", moveSelectedEntry);

cancelEditButton.addEventListener("click", () => {
  if (!state.editMode || !state.previewData) return;
  const changed = currentEditorText() !== (state.previewData.text || "");
  if (changed && !window.confirm("Discard unsaved changes?")) return;
  state.editMode = false;
  updateSelectedMeta(state.previewData);
  renderPreviewContent(state.selectedEntry, state.previewData);
  updateActionState();
});

saveButton.addEventListener("click", async () => {
  if (!state.editMode || !state.previewData) return;
  saveButton.disabled = true;
  cancelEditButton.disabled = true;
  try {
    const text = currentEditorText();
    const saved = await postJson("/api/save", {
      path: state.previewData.path,
      text,
      mtimeNs: state.previewData.mtimeNs,
    });
    state.previewData = {
      ...state.previewData,
      ...saved,
      type: "text",
      text,
      truncated: false,
    };
    updateSelectedEntryFromPreview(state.previewData);
    state.editMode = false;
    updateSelectedMeta(state.previewData);
    renderPreviewContent(state.selectedEntry, state.previewData);
    renderRows();
    listStatus.textContent = `Saved ${state.previewData.name}`;
  } catch (error) {
    listStatus.textContent = error.message;
  } finally {
    saveButton.disabled = false;
    cancelEditButton.disabled = false;
    updateActionState();
  }
});

deleteButton.addEventListener("click", deleteSelectedEntries);

document.addEventListener("keydown", (event) => {
  if (
    event.key === "Delete" &&
    !event.repeat &&
    !shouldIgnoreGlobalKeydown(event) &&
    canDeleteSelected()
  ) {
    event.preventDefault();
    deleteSelectedEntries();
    return;
  }

  if (event.key !== "Escape") return;
  if (isActionMenuOpen()) {
    closeActionMenu();
    actionsMenuButton.focus();
    event.preventDefault();
    return;
  }
  if (state.fullscreenFallback) {
    state.fullscreenFallback = false;
    previewPane.classList.remove("preview-fullscreen");
    document.body.classList.remove("has-preview-fullscreen");
    updateActionState();
  }
});

setupPaneResizer();
updateActionState();
loadDirectory(savedPath(), { fallbackToRoot: true });
