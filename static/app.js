const state = {
  cwd: "/",
  parent: null,
  entries: [],
  selectedPath: null,
  selectedEntry: null,
  previewData: null,
  editMode: false,
  fullscreenFallback: false,
};

const pathInput = document.getElementById("pathInput");
const pathForm = document.getElementById("pathForm");
const refreshButton = document.getElementById("refreshButton");
const upButton = document.getElementById("upButton");
const filterInput = document.getElementById("filterInput");
const breadcrumbs = document.getElementById("breadcrumbs");
const fileRows = document.getElementById("fileRows");
const listStatus = document.getElementById("listStatus");
const selectedName = document.getElementById("selectedName");
const selectedMeta = document.getElementById("selectedMeta");
const previewBody = document.getElementById("previewBody");
const rawLink = document.getElementById("rawLink");
const downloadLink = document.getElementById("downloadLink");
const previewPane = document.querySelector(".preview-pane");
const fullscreenButton = document.getElementById("fullscreenButton");
const editButton = document.getElementById("editButton");
const saveButton = document.getElementById("saveButton");
const cancelEditButton = document.getElementById("cancelEditButton");
const deleteButton = document.getElementById("deleteButton");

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

function canDeleteSelected() {
  return (
    state.selectedEntry &&
    !state.selectedEntry.navigable &&
    (state.selectedEntry.kind === "file" || state.selectedEntry.kind === "symlink")
  );
}

function updateActionState() {
  const editing = state.editMode;
  editButton.disabled = !canEditSelected() || editing;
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

function setPreviewMessage(message, className = "empty-state") {
  previewBody.innerHTML = "";
  const div = document.createElement("div");
  div.className = className;
  div.textContent = message;
  previewBody.appendChild(div);
  updateActionState();
}

function updateSelectedMeta(data, suffix = "") {
  selectedMeta.textContent = `${data.path} | ${formatSize(data.size, "file")} | ${data.mode} | ${data.mime}${suffix}`;
}

function renderTextPreview(data) {
  previewBody.innerHTML = "";
  const pre = document.createElement("pre");
  pre.className = "text-preview";
  pre.textContent = data.truncated
    ? `${data.text}\n\n[truncated at 1 MB]`
    : data.text;
  previewBody.appendChild(pre);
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

function renderMediaPreview(entry, data) {
  const url = apiUrl("/api/raw", entry.path);
  previewBody.innerHTML = "";

  if (data.mime?.startsWith("image/")) {
    const wrap = document.createElement("div");
    wrap.className = "media-preview";
    const img = document.createElement("img");
    img.src = url;
    img.alt = entry.name;
    wrap.appendChild(img);
    previewBody.appendChild(wrap);
    return true;
  }

  if (data.mime === "application/pdf") {
    const iframe = document.createElement("iframe");
    iframe.className = "pdf-preview";
    iframe.src = url;
    previewBody.appendChild(iframe);
    return true;
  }

  if (data.mime?.startsWith("video/")) {
    const wrap = document.createElement("div");
    wrap.className = "media-preview";
    const video = document.createElement("video");
    video.src = url;
    video.controls = true;
    wrap.appendChild(video);
    previewBody.appendChild(wrap);
    return true;
  }

  if (data.mime?.startsWith("audio/")) {
    const wrap = document.createElement("div");
    wrap.className = "media-preview";
    const audio = document.createElement("audio");
    audio.src = url;
    audio.controls = true;
    wrap.appendChild(audio);
    previewBody.appendChild(wrap);
    return true;
  }

  return false;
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
    if (renderMediaPreview(entry, data)) {
      updateActionState();
      return;
    }

    if (data.type === "text") {
      renderTextPreview(data);
    } else {
      previewBody.innerHTML = "";
      const wrap = document.createElement("div");
      wrap.className = "binary-state";
      wrap.appendChild(renderMetadata(data));
      previewBody.appendChild(wrap);
    }
    updateActionState();
  } catch (error) {
    state.previewData = null;
    state.editMode = false;
    setPreviewMessage(error.message, "error-state");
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

function renderDirectory(data) {
  state.cwd = data.path;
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
}

async function loadDirectory(path) {
  if (!confirmDiscardEdit()) return;
  listStatus.textContent = "Loading";
  try {
    const response = await fetch(apiUrl("/api/list", path));
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || response.statusText);
    renderDirectory(data);
  } catch (error) {
    listStatus.textContent = error.message;
    setPreviewMessage(error.message, "error-state");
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

filterInput.addEventListener("input", renderRows);

rawLink.addEventListener("click", (event) => {
  if (!rawLink.href) event.preventDefault();
});

downloadLink.addEventListener("click", (event) => {
  if (!downloadLink.href) event.preventDefault();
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
  const confirmation = window.prompt(`Type "${name}" to delete this file.`);
  if (confirmation === null) return;
  if (confirmation !== name) {
    listStatus.textContent = "Delete cancelled: file name did not match";
    return;
  }

  deleteButton.disabled = true;
  try {
    const result = await postJson("/api/delete", {
      path: state.selectedEntry.path,
      confirmName: confirmation,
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
loadDirectory("/");
