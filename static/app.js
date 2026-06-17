const state = {
  cwd: "/",
  parent: null,
  entries: [],
  selectedPath: null,
  selectedEntry: null,
  previewData: null,
  editMode: false,
  fullscreenFallback: false,
  floatingWindows: new Map(),
  nextFloatingId: 1,
  floatingZIndex: 1200,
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
const previewPane = document.querySelector(".preview-pane");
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
const DELETE_CONFIRMATION = "yes";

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
    state.previewData?.type === "text" &&
    !state.previewData?.truncated &&
    state.previewData?.editable !== false
  );
}

function canFloatSelected() {
  return (
    state.selectedEntry &&
    ["file", "symlink"].includes(state.selectedEntry.kind) &&
    state.previewData
  );
}

function canManageSelected() {
  return (
    state.selectedEntry &&
    ["directory", "file", "symlink"].includes(state.selectedEntry.kind)
  );
}

function canDeleteSelected() {
  return canManageSelected();
}

function deleteTargetLabel(entry) {
  if (entry.kind === "directory") return "folder and all of its contents";
  if (entry.kind === "symlink") return "symlink";
  return "file";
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
  if (enabled) {
    rawLink.href = apiUrl("/api/raw", path);
    downloadLink.href = apiUrl("/api/download", path);
    rawLink.removeAttribute("aria-disabled");
    downloadLink.removeAttribute("aria-disabled");
  } else {
    rawLink.removeAttribute("href");
    downloadLink.removeAttribute("href");
    rawLink.setAttribute("aria-disabled", "true");
    downloadLink.setAttribute("aria-disabled", "true");
  }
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

function renderBreadcrumbs() {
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

  fileRows.innerHTML = "";
  for (const entry of rows) {
    const tr = document.createElement("tr");
    tr.className = "file-row";
    if (entry.path === state.selectedPath) tr.classList.add("selected");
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
    tr.addEventListener("click", () => activateEntry(entry));
    tr.addEventListener("dblclick", () => {
      if (entry.navigable) loadDirectory(entry.path);
    });
    tr.addEventListener("keydown", (event) => {
      if (event.key === "Enter") activateEntry(entry);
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
    renderTextPreview(data, target);
  } else {
    renderBinaryPreview(data, target);
  }
}

function clamp(value, min, max) {
  if (max < min) return min;
  return Math.min(Math.max(value, min), max);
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

async function previewFile(entry) {
  state.selectedPath = entry.path;
  state.selectedEntry = entry;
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

    state.previewData = data;
    updateSelectedEntryFromPreview(data);
    updateSelectedMeta(data);
    renderPreviewContent(entry, data);
    updateActionState();
    return data;
  } catch (error) {
    state.previewData = null;
    state.editMode = false;
    setPreviewMessage(error.message, "error-state");
    return null;
  }
}

function previewDirectory(entry) {
  state.selectedPath = entry.path;
  state.selectedEntry = entry;
  state.previewData = null;
  state.editMode = false;
  selectedName.textContent = entry.name;
  selectedMeta.textContent = `${entry.path} | ${entry.mode}`;
  setLinks(entry.path, false);
  setPreviewMessage("Directory selected");
  renderRows();
}

function activateEntry(entry) {
  if (state.editMode && entry.path === state.selectedPath) return;
  if (!confirmDiscardEdit()) return;
  if (entry.navigable) {
    previewDirectory(entry);
  } else if (entry.kind === "file" || entry.kind === "symlink") {
    previewFile(entry);
  } else {
    state.selectedPath = entry.path;
    state.selectedEntry = entry;
    state.previewData = null;
    state.editMode = false;
    selectedName.textContent = entry.name;
    selectedMeta.textContent = `${entry.path} | ${entry.kind} | ${entry.mode}`;
    setLinks(entry.path, false);
    setPreviewMessage("Special file selected");
    renderRows();
  }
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
  state.selectedPath = null;
  state.selectedEntry = null;
  state.previewData = null;
  state.editMode = false;
  pathInput.value = state.cwd;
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

  if (entry.navigable) {
    previewDirectory(entry);
    return;
  }

  if (entry.kind === "file" || entry.kind === "symlink") {
    const preview = await previewFile(entry);
    if (editAfterPreview && preview?.type === "text" && canEditSelected()) {
      renderTextEditor(preview);
    }
    return;
  }

  activateEntry(entry);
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

pathForm.addEventListener("submit", (event) => {
  event.preventDefault();
  loadDirectory(pathInput.value.trim() || "/");
});

refreshButton.addEventListener("click", () => loadDirectory(state.cwd));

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

rawLink.addEventListener("click", (event) => {
  if (!rawLink.href) event.preventDefault();
});

downloadLink.addEventListener("click", (event) => {
  if (!downloadLink.href) event.preventDefault();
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
  renderTextPreview(state.previewData);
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
    renderTextPreview(state.previewData);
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

deleteButton.addEventListener("click", async () => {
  if (!canDeleteSelected()) return;
  const name = state.selectedEntry.name;
  const label = deleteTargetLabel(state.selectedEntry);
  const confirmation = window.prompt(`Type "${DELETE_CONFIRMATION}" to delete this ${label}: ${name}.`);
  if (confirmation === null) return;
  const normalizedConfirmation = confirmation.trim().toLowerCase();
  if (normalizedConfirmation !== DELETE_CONFIRMATION) {
    listStatus.textContent = `Delete cancelled: type ${DELETE_CONFIRMATION} to confirm`;
    return;
  }

  deleteButton.disabled = true;
  try {
    const result = await postJson("/api/delete", {
      path: state.selectedEntry.path,
      confirmDelete: normalizedConfirmation,
    });
    await loadDirectory(result.parent || state.cwd);
    listStatus.textContent = `Deleted ${name}`;
  } catch (error) {
    listStatus.textContent = error.message;
    updateActionState();
  }
});

document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && state.fullscreenFallback) {
    state.fullscreenFallback = false;
    previewPane.classList.remove("preview-fullscreen");
    document.body.classList.remove("has-preview-fullscreen");
    updateActionState();
  }
});

updateActionState();
loadDirectory(savedPath(), { fallbackToRoot: true });
