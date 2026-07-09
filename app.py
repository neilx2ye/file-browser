#!/usr/bin/env python3
import argparse
import errno
import json
import mimetypes
import os
import posixpath
import re
import shutil
import stat
import sys
import tempfile
import zipfile
from datetime import datetime, timezone
from email import policy
from email.parser import BytesHeaderParser
from http import HTTPStatus
from http.server import ThreadingHTTPServer, BaseHTTPRequestHandler
from pathlib import Path
from urllib.parse import parse_qs, quote, unquote, urlparse


ROOT = Path(__file__).resolve().parent
STATIC_DIR = ROOT / "static"
DEFAULT_HOST = "127.0.0.1"
DEFAULT_PORT = 2222
TEXT_LIMIT = 1024 * 1024
JSON_BODY_LIMIT = TEXT_LIMIT + 4096
COPY_CHUNK = 1024 * 512
FORM_FIELD_LIMIT = 64 * 1024
MULTIPART_HEADER_LIMIT = 64 * 1024
DELETE_CONFIRMATION = "yes"
MARKDOWN_MIME = "text/markdown"
ZIP_MIME = "application/zip"

for extension in (".md", ".markdown", ".mdown", ".mkd", ".mkdn"):
    mimetypes.add_type(MARKDOWN_MIME, extension)


class UploadedFile:
    def __init__(self, filename, file):
        self.filename = filename
        self.file = file


class ReusableThreadingHTTPServer(ThreadingHTTPServer):
    allow_reuse_address = True


def validate_entry_name(value, label="Name"):
    if not isinstance(value, str):
        raise ValueError(f"{label} is required")
    name = value.replace("\x00", "").strip()
    if not name:
        raise ValueError(f"{label} is required")
    if name in (".", ".."):
        raise ValueError(f"{label} is invalid")
    if "/" in name or "\\" in name:
        raise ValueError(f"{label} cannot contain path separators")
    return name


def validate_upload_path(value):
    if not isinstance(value, str):
        raise ValueError("File path is required")
    normalized = value.replace("\x00", "").replace("\\", "/")
    if not normalized:
        raise ValueError("File path is required")
    if normalized.startswith("/"):
        raise ValueError("File path must be relative")

    parts = []
    for segment in normalized.split("/"):
        parts.append(validate_entry_name(segment, "File path segment"))
    return "/".join(parts)


def upload_path_parts(relative_path):
    return relative_path.split("/")


def upload_target_path(directory, relative_path):
    return os.path.join(directory, *upload_path_parts(relative_path))


def validate_upload_parent_path(directory, relative_path):
    current = directory
    for part in upload_path_parts(relative_path)[:-1]:
        current = os.path.join(current, part)
        try:
            parent_lstat = os.lstat(current)
        except FileNotFoundError:
            continue
        if not stat.S_ISDIR(parent_lstat.st_mode):
            raise ValueError("Parent path exists and is not a directory")


def ensure_upload_parent_path(directory, relative_path):
    current = directory
    for part in upload_path_parts(relative_path)[:-1]:
        current = os.path.join(current, part)
        try:
            os.mkdir(current)
        except FileExistsError:
            pass
        parent_lstat = os.lstat(current)
        if not stat.S_ISDIR(parent_lstat.st_mode):
            raise NotADirectoryError(f"{current} exists and is not a directory")
    return current


def parse_multipart_boundary(content_type):
    header = f"Content-Type: {content_type}\r\n\r\n".encode("utf-8", "replace")
    message = BytesHeaderParser(policy=policy.default).parsebytes(header)
    boundary = message.get_boundary()
    if not boundary:
        raise ValueError("Missing multipart boundary")
    try:
        return boundary.encode("ascii")
    except UnicodeEncodeError as exc:
        raise ValueError("Multipart boundary must be ASCII") from exc


def strip_line_ending(value):
    if value.endswith(b"\r\n"):
        return value[:-2]
    if value.endswith(b"\n"):
        return value[:-1]
    return value


def normalize_path(value):
    if not value:
        return "/"
    value = value.replace("\x00", "")
    if value.startswith("~"):
        value = os.path.expanduser(value)
    if not os.path.isabs(value):
        value = "/" + value
    normalized = os.path.normpath(value)
    if normalized == ".":
        return "/"
    return normalized


def query_value(query, name, default=""):
    values = query.get(name)
    if not values:
        return default
    return values[0]


def human_mode(mode):
    return stat.filemode(mode)


def iso_mtime(timestamp):
    return datetime.fromtimestamp(timestamp, timezone.utc).isoformat()


def json_mtime_ns(stat_result):
    return str(stat_result.st_mtime_ns)


def entry_kind(lstat_result):
    mode = lstat_result.st_mode
    if stat.S_ISDIR(mode):
        return "directory"
    if stat.S_ISREG(mode):
        return "file"
    if stat.S_ISLNK(mode):
        return "symlink"
    if stat.S_ISFIFO(mode):
        return "fifo"
    if stat.S_ISSOCK(mode):
        return "socket"
    if stat.S_ISCHR(mode):
        return "char"
    if stat.S_ISBLK(mode):
        return "block"
    return "other"


def can_preview_as_text(path, size):
    if size > TEXT_LIMIT:
        return False

    try:
        with open(path, "rb") as handle:
            sample = handle.read(min(size, 8192))
    except OSError:
        return False

    if b"\x00" in sample:
        return False
    if not sample:
        return True

    control = 0
    for byte in sample:
        if byte < 32 and byte not in (9, 10, 13, 27):
            control += 1
    return control / len(sample) < 0.08


def safe_json(handler, payload, status=HTTPStatus.OK):
    body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    handler.send_response(status)
    handler.send_header("Content-Type", "application/json; charset=utf-8")
    handler.send_header("Content-Length", str(len(body)))
    handler.send_header("Cache-Control", "no-store")
    handler.end_headers()
    if handler.command != "HEAD":
        handler.wfile.write(body)


def safe_error(handler, status, message):
    safe_json(handler, {"error": message}, status)


def static_path(request_path):
    if request_path == "/":
        request_path = "/index.html"
    if request_path.startswith("/static/"):
        request_path = request_path[len("/static"):]
    request_path = posixpath.normpath(unquote(request_path)).lstrip("/")
    candidate = (STATIC_DIR / request_path).resolve()
    try:
        candidate.relative_to(STATIC_DIR.resolve())
    except ValueError:
        return None
    return candidate


def require_directory(handler, target):
    try:
        directory_stat = os.stat(target)
    except OSError as exc:
        safe_error(handler, HTTPStatus.NOT_FOUND, str(exc))
        return None

    if not stat.S_ISDIR(directory_stat.st_mode):
        safe_error(handler, HTTPStatus.BAD_REQUEST, "Path is not a directory")
        return None
    return directory_stat


def require_movable_entry(handler, target, action):
    basename = os.path.basename(target.rstrip(os.sep))
    if not basename:
        safe_error(handler, HTTPStatus.BAD_REQUEST, f"Root directory cannot be {action}")
        return None

    try:
        entry_lstat = os.lstat(target)
    except OSError as exc:
        safe_error(handler, HTTPStatus.NOT_FOUND, str(exc))
        return None

    is_regular = stat.S_ISREG(entry_lstat.st_mode)
    is_directory = stat.S_ISDIR(entry_lstat.st_mode)
    is_symlink = stat.S_ISLNK(entry_lstat.st_mode)
    if not (is_regular or is_directory or is_symlink):
        safe_error(
            handler,
            HTTPStatus.BAD_REQUEST,
            "Only regular files, directories, and symlinks can be changed",
        )
        return None
    return basename, entry_lstat


def path_exists(path):
    try:
        os.lstat(path)
        return True
    except FileNotFoundError:
        return False


def move_path(source, destination):
    try:
        os.rename(source, destination)
    except OSError as exc:
        if exc.errno != errno.EXDEV:
            raise
        shutil.move(source, destination)


def zip_datetime(timestamp):
    try:
        value = datetime.fromtimestamp(timestamp)
    except (OSError, OverflowError, ValueError):
        return (1980, 1, 1, 0, 0, 0)

    if value.year < 1980:
        return (1980, 1, 1, 0, 0, 0)
    if value.year > 2107:
        return (2107, 12, 31, 23, 59, 58)
    return value.timetuple()[:6]


def zip_arcname(root_name, relative_path="", is_dir=False):
    parts = []
    if relative_path and relative_path != ".":
        parts = [part for part in relative_path.split(os.sep) if part]
    arcname = posixpath.join(root_name, *parts) if parts else root_name
    if is_dir and not arcname.endswith("/"):
        arcname += "/"
    return arcname


def zip_info_for_entry(arcname, lstat_result, compress_type=zipfile.ZIP_STORED):
    info = zipfile.ZipInfo(arcname, zip_datetime(lstat_result.st_mtime))
    info.create_system = 3
    info.compress_type = compress_type
    info.external_attr = (lstat_result.st_mode & 0xFFFF) << 16
    if stat.S_ISDIR(lstat_result.st_mode):
        info.external_attr |= 0x10
    return info


def zip_text_info(arcname):
    info = zipfile.ZipInfo(arcname, datetime.now().timetuple()[:6])
    info.create_system = 3
    info.compress_type = zipfile.ZIP_DEFLATED
    info.external_attr = (stat.S_IFREG | 0o644) << 16
    return info


def response_entry(path):
    path_lstat = os.lstat(path)
    kind = entry_kind(path_lstat)
    navigable = kind == "directory"
    target_kind = None
    target_path = None

    if kind == "symlink":
        try:
            target_path = os.path.realpath(path)
            target_stat = os.stat(path)
            target_kind = entry_kind(target_stat)
            navigable = stat.S_ISDIR(target_stat.st_mode)
        except OSError:
            target_kind = "missing"

    return {
        "name": os.path.basename(path),
        "path": path,
        "kind": kind,
        "targetKind": target_kind,
        "targetPath": target_path,
        "navigable": navigable,
        "size": path_lstat.st_size,
        "mtime": iso_mtime(path_lstat.st_mtime),
        "mtimeNs": json_mtime_ns(path_lstat),
        "mode": human_mode(path_lstat.st_mode),
        "uid": path_lstat.st_uid,
        "gid": path_lstat.st_gid,
    }


class FileBrowserHandler(BaseHTTPRequestHandler):
    server_version = "LocalFileBrowser/1.0"

    def log_message(self, fmt, *args):
        sys.stderr.write(
            "%s - - [%s] %s\n"
            % (self.client_address[0], self.log_date_time_string(), fmt % args)
        )

    def do_HEAD(self):
        self.dispatch()

    def do_GET(self):
        self.dispatch()

    def do_POST(self):
        parsed = urlparse(self.path)
        if parsed.path == "/api/save":
            self.api_save()
        elif parsed.path == "/api/delete":
            self.api_delete()
        elif parsed.path == "/api/rename":
            self.api_rename()
        elif parsed.path == "/api/move":
            self.api_move()
        elif parsed.path == "/api/create-folder":
            self.api_create_folder()
        elif parsed.path == "/api/create-file":
            self.api_create_file()
        elif parsed.path == "/api/upload":
            self.api_upload()
        else:
            safe_error(self, HTTPStatus.NOT_FOUND, "Not found")

    def dispatch(self):
        parsed = urlparse(self.path)
        query = parse_qs(parsed.query, keep_blank_values=True)
        path = parsed.path

        if path == "/api/list":
            self.api_list(query)
        elif path == "/api/disk-usage":
            self.api_disk_usage(query)
        elif path == "/api/preview":
            self.api_preview(query)
        elif path == "/api/raw":
            self.api_file(query, inline=True)
        elif path == "/api/download":
            self.api_file(query, inline=False)
        elif path == "/" or path.startswith("/static/"):
            self.serve_static(path)
        else:
            self.send_error(HTTPStatus.NOT_FOUND, "Not found")

    def serve_static(self, request_path):
        candidate = static_path(request_path)
        if candidate is None or not candidate.is_file():
            self.send_error(HTTPStatus.NOT_FOUND, "Not found")
            return

        content_type = mimetypes.guess_type(candidate.name)[0] or "application/octet-stream"
        try:
            size = candidate.stat().st_size
            self.send_response(HTTPStatus.OK)
            self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(size))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            if self.command != "HEAD":
                with open(candidate, "rb") as handle:
                    shutil.copyfileobj(handle, self.wfile)
        except OSError as exc:
            safe_error(self, HTTPStatus.INTERNAL_SERVER_ERROR, str(exc))

    def api_list(self, query):
        target = normalize_path(query_value(query, "path", "/"))
        try:
            lstat_result = os.lstat(target)
        except OSError as exc:
            safe_error(self, HTTPStatus.NOT_FOUND, str(exc))
            return

        if stat.S_ISLNK(lstat_result.st_mode):
            try:
                if not stat.S_ISDIR(os.stat(target).st_mode):
                    safe_error(self, HTTPStatus.BAD_REQUEST, "Path is not a directory")
                    return
            except OSError as exc:
                safe_error(self, HTTPStatus.BAD_REQUEST, str(exc))
                return
        elif not stat.S_ISDIR(lstat_result.st_mode):
            safe_error(self, HTTPStatus.BAD_REQUEST, "Path is not a directory")
            return

        entries = []
        errors = []
        try:
            with os.scandir(target) as iterator:
                for item in iterator:
                    item_path = os.path.join(target, item.name)
                    try:
                        item_lstat = item.stat(follow_symlinks=False)
                        kind = entry_kind(item_lstat)
                        navigable = kind == "directory"
                        target_kind = None
                        target_path = None

                        if kind == "symlink":
                            try:
                                target_path = os.path.realpath(item_path)
                                target_stat = item.stat(follow_symlinks=True)
                                target_kind = entry_kind(target_stat)
                                navigable = stat.S_ISDIR(target_stat.st_mode)
                            except OSError:
                                target_kind = "missing"

                        entries.append(
                            {
                                "name": item.name,
                                "path": item_path,
                                "kind": kind,
                                "targetKind": target_kind,
                                "targetPath": target_path,
                                "navigable": navigable,
                                "size": item_lstat.st_size,
                                "mtime": iso_mtime(item_lstat.st_mtime),
                                "mtimeNs": json_mtime_ns(item_lstat),
                                "mode": human_mode(item_lstat.st_mode),
                                "uid": item_lstat.st_uid,
                                "gid": item_lstat.st_gid,
                            }
                        )
                    except OSError as exc:
                        errors.append({"name": item.name, "error": str(exc)})
        except OSError as exc:
            safe_error(self, HTTPStatus.FORBIDDEN, str(exc))
            return

        entries.sort(
            key=lambda row: (
                0 if row["navigable"] else 1,
                row["kind"] != "file",
                row["name"].lower(),
            )
        )

        parent = None if target == "/" else os.path.dirname(target.rstrip("/")) or "/"
        safe_json(
            self,
            {
                "path": target,
                "parent": parent,
                "entries": entries,
                "errors": errors,
            },
        )

    def api_disk_usage(self, query):
        target = normalize_path(query_value(query, "path", "/"))
        try:
            os.stat(target)
        except OSError as exc:
            safe_error(self, HTTPStatus.NOT_FOUND, str(exc))
            return

        try:
            usage = shutil.disk_usage(target)
        except OSError as exc:
            safe_error(self, HTTPStatus.FORBIDDEN, str(exc))
            return

        used = usage.total - usage.free
        percent_used = (used / usage.total * 100) if usage.total else 0
        safe_json(
            self,
            {
                "ok": True,
                "path": target,
                "total": usage.total,
                "used": used,
                "free": usage.free,
                "percentUsed": percent_used,
            },
        )

    def api_preview(self, query):
        target = normalize_path(query_value(query, "path", ""))
        try:
            file_stat = os.stat(target)
        except OSError as exc:
            safe_error(self, HTTPStatus.NOT_FOUND, str(exc))
            return

        if not stat.S_ISREG(file_stat.st_mode):
            safe_error(self, HTTPStatus.BAD_REQUEST, "Path is not a regular file")
            return

        mime = mimetypes.guess_type(target)[0] or "application/octet-stream"
        info = {
            "path": target,
            "name": os.path.basename(target),
            "size": file_stat.st_size,
            "mtime": iso_mtime(file_stat.st_mtime),
            "mtimeNs": json_mtime_ns(file_stat),
            "mode": human_mode(file_stat.st_mode),
            "uid": file_stat.st_uid,
            "gid": file_stat.st_gid,
            "mime": mime,
        }

        if not can_preview_as_text(target, file_stat.st_size):
            safe_json(self, {**info, "type": "binary", "text": "", "truncated": False})
            return

        try:
            with open(target, "rb") as handle:
                raw = handle.read(TEXT_LIMIT + 1)
        except OSError as exc:
            safe_error(self, HTTPStatus.FORBIDDEN, str(exc))
            return

        truncated = len(raw) > TEXT_LIMIT
        if truncated:
            raw = raw[:TEXT_LIMIT]
        try:
            text = raw.decode("utf-8")
            editable = not truncated
        except UnicodeDecodeError:
            text = raw.decode("utf-8", errors="replace")
            editable = False
        safe_json(
            self,
            {
                **info,
                "type": "text",
                "text": text,
                "truncated": truncated,
                "editable": editable,
            },
        )

    def api_save(self):
        body = self.read_json_body()
        if body is None:
            return

        target = normalize_path(body.get("path", ""))
        text = body.get("text")
        expected_mtime_ns = body.get("mtimeNs")

        if not isinstance(text, str):
            safe_error(self, HTTPStatus.BAD_REQUEST, "Missing text")
            return

        encoded = text.encode("utf-8")
        if len(encoded) > TEXT_LIMIT:
            safe_error(self, HTTPStatus.REQUEST_ENTITY_TOO_LARGE, "Text is larger than 1 MB")
            return

        try:
            file_stat = os.stat(target)
        except OSError as exc:
            safe_error(self, HTTPStatus.NOT_FOUND, str(exc))
            return

        if not stat.S_ISREG(file_stat.st_mode):
            safe_error(self, HTTPStatus.BAD_REQUEST, "Path is not a regular file")
            return

        if not can_preview_as_text(target, file_stat.st_size):
            safe_error(self, HTTPStatus.BAD_REQUEST, "Only text files up to 1 MB can be edited")
            return

        try:
            with open(target, "rb") as handle:
                handle.read(TEXT_LIMIT + 1).decode("utf-8")
        except UnicodeDecodeError:
            safe_error(self, HTTPStatus.BAD_REQUEST, "Only UTF-8 text files can be edited")
            return
        except OSError as exc:
            safe_error(self, HTTPStatus.FORBIDDEN, str(exc))
            return

        if expected_mtime_ns is not None:
            try:
                expected_mtime_ns = int(expected_mtime_ns)
            except (TypeError, ValueError):
                safe_error(self, HTTPStatus.BAD_REQUEST, "Invalid mtimeNs")
                return
            if expected_mtime_ns != file_stat.st_mtime_ns:
                safe_error(
                    self,
                    HTTPStatus.CONFLICT,
                    "File changed on disk. Reload it before saving.",
                )
                return

        try:
            with open(target, "wb") as handle:
                handle.write(encoded)
                handle.flush()
                os.fsync(handle.fileno())
            updated = os.stat(target)
        except OSError as exc:
            safe_error(self, HTTPStatus.FORBIDDEN, str(exc))
            return

        safe_json(
            self,
            {
                "ok": True,
                "path": target,
                "name": os.path.basename(target),
                "size": updated.st_size,
                "mtime": iso_mtime(updated.st_mtime),
                "mtimeNs": json_mtime_ns(updated),
                "mode": human_mode(updated.st_mode),
                "uid": updated.st_uid,
                "gid": updated.st_gid,
            },
        )

    def api_delete(self):
        body = self.read_json_body()
        if body is None:
            return

        raw_paths = body.get("paths")
        if raw_paths is None:
            raw_paths = [body.get("path", "")]
        elif not isinstance(raw_paths, list):
            safe_error(self, HTTPStatus.BAD_REQUEST, "Paths must be an array")
            return

        confirm_delete = body.get("confirmDelete")

        if isinstance(confirm_delete, str):
            confirm_delete = confirm_delete.strip().lower()

        if confirm_delete != DELETE_CONFIRMATION:
            safe_error(
                self,
                HTTPStatus.BAD_REQUEST,
                f'Delete confirmation must be "{DELETE_CONFIRMATION}"',
            )
            return

        targets = []
        seen = set()
        for raw_path in raw_paths:
            if not isinstance(raw_path, str):
                safe_error(self, HTTPStatus.BAD_REQUEST, "Each path must be a string")
                return
            target = normalize_path(raw_path)
            basename = os.path.basename(target.rstrip(os.sep))
            if not basename:
                safe_error(self, HTTPStatus.BAD_REQUEST, "Root directory cannot be deleted")
                return
            if target in seen:
                continue
            seen.add(target)
            targets.append(target)

        if not targets:
            safe_error(self, HTTPStatus.BAD_REQUEST, "At least one path is required")
            return

        deletions = []
        parents = set()
        for target in targets:
            entry_info = require_movable_entry(self, target, "deleted")
            if entry_info is None:
                return
            _, entry_lstat = entry_info
            deletions.append((target, entry_lstat))
            parents.add(os.path.dirname(target.rstrip("/")) or "/")

        try:
            for target, entry_lstat in deletions:
                if stat.S_ISDIR(entry_lstat.st_mode):
                    shutil.rmtree(target)
                else:
                    os.unlink(target)
        except OSError as exc:
            safe_error(self, HTTPStatus.FORBIDDEN, str(exc))
            return

        parent = next(iter(parents)) if len(parents) == 1 else None
        safe_json(
            self,
            {
                "ok": True,
                "deleted": len(deletions),
                "paths": targets,
                "parent": parent,
            },
        )

    def api_rename(self):
        body = self.read_json_body()
        if body is None:
            return

        target = normalize_path(body.get("path", ""))
        entry_info = require_movable_entry(self, target, "renamed")
        if entry_info is None:
            return
        old_name, _ = entry_info

        try:
            new_name = validate_entry_name(body.get("name"), "New name")
        except ValueError as exc:
            safe_error(self, HTTPStatus.BAD_REQUEST, str(exc))
            return

        parent = os.path.dirname(target.rstrip(os.sep)) or os.sep
        destination = os.path.join(parent, new_name)
        if destination == target:
            safe_json(
                self,
                {
                    "ok": True,
                    "path": target,
                    "oldPath": target,
                    "parent": parent,
                    "entry": response_entry(target),
                },
            )
            return

        try:
            destination_exists = path_exists(destination)
        except OSError as exc:
            safe_error(self, HTTPStatus.FORBIDDEN, str(exc))
            return
        if destination_exists:
            safe_error(self, HTTPStatus.CONFLICT, "A file or folder already exists with that name")
            return

        try:
            os.rename(target, destination)
            renamed = response_entry(destination)
        except FileExistsError:
            safe_error(self, HTTPStatus.CONFLICT, "A file or folder already exists with that name")
            return
        except OSError as exc:
            safe_error(self, HTTPStatus.FORBIDDEN, str(exc))
            return

        safe_json(
            self,
            {
                "ok": True,
                "path": destination,
                "oldPath": target,
                "oldName": old_name,
                "parent": parent,
                "entry": renamed,
            },
        )

    def api_move(self):
        body = self.read_json_body()
        if body is None:
            return

        target = normalize_path(body.get("path", ""))
        entry_info = require_movable_entry(self, target, "moved")
        if entry_info is None:
            return
        name, entry_lstat = entry_info

        destination_directory = normalize_path(body.get("directory", ""))
        if require_directory(self, destination_directory) is None:
            return

        old_parent = os.path.dirname(target.rstrip(os.sep)) or os.sep
        destination = os.path.join(destination_directory, name)
        if destination == target:
            safe_json(
                self,
                {
                    "ok": True,
                    "path": target,
                    "oldPath": target,
                    "parent": old_parent,
                    "targetDirectory": destination_directory,
                    "entry": response_entry(target),
                },
            )
            return

        if stat.S_ISDIR(entry_lstat.st_mode):
            source_real = os.path.realpath(target)
            destination_parent_real = os.path.realpath(destination_directory)
            if os.path.commonpath([source_real, destination_parent_real]) == source_real:
                safe_error(self, HTTPStatus.BAD_REQUEST, "A folder cannot be moved into itself")
                return

        try:
            destination_exists = path_exists(destination)
        except OSError as exc:
            safe_error(self, HTTPStatus.FORBIDDEN, str(exc))
            return
        if destination_exists:
            safe_error(
                self,
                HTTPStatus.CONFLICT,
                "A file or folder already exists with that name in the target directory",
            )
            return

        try:
            move_path(target, destination)
            moved = response_entry(destination)
        except FileExistsError:
            safe_error(
                self,
                HTTPStatus.CONFLICT,
                "A file or folder already exists with that name in the target directory",
            )
            return
        except OSError as exc:
            safe_error(self, HTTPStatus.FORBIDDEN, str(exc))
            return

        safe_json(
            self,
            {
                "ok": True,
                "path": destination,
                "oldPath": target,
                "parent": old_parent,
                "targetDirectory": destination_directory,
                "entry": moved,
            },
        )

    def api_create_folder(self):
        body = self.read_json_body()
        if body is None:
            return

        directory = normalize_path(body.get("path", "/"))
        if require_directory(self, directory) is None:
            return

        try:
            name = validate_entry_name(body.get("name"), "Folder name")
        except ValueError as exc:
            safe_error(self, HTTPStatus.BAD_REQUEST, str(exc))
            return

        target = os.path.join(directory, name)
        try:
            os.mkdir(target)
            created = response_entry(target)
        except FileExistsError:
            safe_error(self, HTTPStatus.CONFLICT, "A file or folder already exists with that name")
            return
        except OSError as exc:
            safe_error(self, HTTPStatus.FORBIDDEN, str(exc))
            return

        safe_json(self, {"ok": True, "path": target, "parent": directory, "entry": created})

    def api_create_file(self):
        body = self.read_json_body()
        if body is None:
            return

        directory = normalize_path(body.get("path", "/"))
        if require_directory(self, directory) is None:
            return

        try:
            name = validate_entry_name(body.get("name"), "File name")
        except ValueError as exc:
            safe_error(self, HTTPStatus.BAD_REQUEST, str(exc))
            return

        text = body.get("text", "")
        if not isinstance(text, str):
            safe_error(self, HTTPStatus.BAD_REQUEST, "Text must be a string")
            return

        encoded = text.encode("utf-8")
        if len(encoded) > TEXT_LIMIT:
            safe_error(self, HTTPStatus.REQUEST_ENTITY_TOO_LARGE, "Text is larger than 1 MB")
            return

        target = os.path.join(directory, name)
        flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL
        if hasattr(os, "O_NOFOLLOW"):
            flags |= os.O_NOFOLLOW

        try:
            fd = os.open(target, flags, 0o666)
            with os.fdopen(fd, "wb") as handle:
                handle.write(encoded)
                handle.flush()
                os.fsync(handle.fileno())
            created = response_entry(target)
        except FileExistsError:
            safe_error(self, HTTPStatus.CONFLICT, "A file or folder already exists with that name")
            return
        except OSError as exc:
            safe_error(self, HTTPStatus.FORBIDDEN, str(exc))
            return

        safe_json(self, {"ok": True, "path": target, "parent": directory, "entry": created})

    def api_upload(self):
        content_type = self.headers.get("Content-Type", "")
        if not content_type.lower().startswith("multipart/form-data"):
            safe_error(self, HTTPStatus.UNSUPPORTED_MEDIA_TYPE, "Expected multipart/form-data")
            return

        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            safe_error(self, HTTPStatus.BAD_REQUEST, "Invalid Content-Length")
            return

        if length <= 0:
            safe_error(self, HTTPStatus.BAD_REQUEST, "Missing request body")
            return

        try:
            fields, file_fields = self.read_multipart_form(content_type, length)
        except (OSError, ValueError) as exc:
            safe_error(self, HTTPStatus.BAD_REQUEST, str(exc))
            return

        try:
            directory = normalize_path(self.first_form_value(fields, "path", "/"))
            if require_directory(self, directory) is None:
                return

            overwrite = self.first_form_value(fields, "overwrite", "").lower() in {
                "1",
                "true",
                "yes",
                "on",
            }
            if not file_fields:
                safe_error(self, HTTPStatus.BAD_REQUEST, "No files were selected")
                return

            validated_fields = []
            planned = []
            seen_paths = set()
            conflicts = []
            errors = []

            for field in file_fields:
                try:
                    relative_path = validate_upload_path(field.filename)
                except ValueError as exc:
                    errors.append({"name": field.filename or "", "error": str(exc)})
                    continue

                if relative_path in seen_paths:
                    errors.append({"name": relative_path, "error": "Duplicate file path in upload"})
                    continue
                seen_paths.add(relative_path)
                validated_fields.append((field, relative_path))

            for _, relative_path in validated_fields:
                parts = upload_path_parts(relative_path)
                parent_conflict = next(
                    (
                        "/".join(parts[:index])
                        for index in range(1, len(parts))
                        if "/".join(parts[:index]) in seen_paths
                    ),
                    None,
                )
                if parent_conflict:
                    errors.append(
                        {
                            "name": relative_path,
                            "error": f"Parent path is also selected as a file: {parent_conflict}",
                        }
                    )

            for field, relative_path in validated_fields:
                try:
                    validate_upload_parent_path(directory, relative_path)
                except ValueError as exc:
                    errors.append({"name": relative_path, "error": str(exc)})
                    continue

                target = upload_target_path(directory, relative_path)
                try:
                    existing = os.lstat(target)
                    if not stat.S_ISREG(existing.st_mode):
                        errors.append(
                            {
                                "name": relative_path,
                                "error": "Target exists and is not a regular file",
                            }
                        )
                    elif not overwrite:
                        conflicts.append(relative_path)
                    else:
                        planned.append((field, target, relative_path))
                except FileNotFoundError:
                    planned.append((field, target, relative_path))
                except OSError as exc:
                    errors.append({"name": relative_path, "error": str(exc)})

            if errors:
                safe_json(
                    self,
                    {
                        "error": "One or more files could not be uploaded",
                        "errors": errors,
                        "conflicts": conflicts,
                        "path": directory,
                    },
                    HTTPStatus.BAD_REQUEST,
                )
                return

            if conflicts:
                safe_json(
                    self,
                    {
                        "error": "One or more files already exist",
                        "conflicts": conflicts,
                        "path": directory,
                    },
                    HTTPStatus.CONFLICT,
                )
                return

            uploaded = []
            flags = os.O_WRONLY | os.O_CREAT
            flags |= os.O_TRUNC if overwrite else os.O_EXCL
            if hasattr(os, "O_NOFOLLOW"):
                flags |= os.O_NOFOLLOW

            for field, target, relative_path in planned:
                try:
                    field.file.seek(0)
                    ensure_upload_parent_path(directory, relative_path)
                    fd = os.open(target, flags, 0o666)
                    with os.fdopen(fd, "wb") as handle:
                        shutil.copyfileobj(field.file, handle, COPY_CHUNK)
                        handle.flush()
                        os.fsync(handle.fileno())
                    uploaded.append(response_entry(target))
                except FileExistsError:
                    safe_json(
                        self,
                        {
                            "error": f"{relative_path} already exists",
                            "conflicts": [relative_path],
                            "uploaded": uploaded,
                            "path": directory,
                        },
                        HTTPStatus.CONFLICT,
                    )
                    return
                except OSError as exc:
                    safe_json(
                        self,
                        {
                            "error": str(exc),
                            "uploaded": uploaded,
                            "path": directory,
                        },
                        HTTPStatus.FORBIDDEN,
                    )
                    return

            safe_json(
                self,
                {
                    "ok": True,
                    "path": directory,
                    "uploaded": uploaded,
                },
            )
        finally:
            for field in file_fields:
                field.file.close()

    def api_file(self, query, inline):
        target = normalize_path(query_value(query, "path", ""))
        try:
            file_stat = os.stat(target)
        except OSError as exc:
            safe_error(self, HTTPStatus.NOT_FOUND, str(exc))
            return

        if stat.S_ISDIR(file_stat.st_mode):
            if inline:
                safe_error(self, HTTPStatus.BAD_REQUEST, "Path is not a regular file")
                return
            self.api_directory_download(target, file_stat)
            return

        if not stat.S_ISREG(file_stat.st_mode):
            safe_error(self, HTTPStatus.BAD_REQUEST, "Path is not a regular file")
            return

        content_type = mimetypes.guess_type(target)[0] or "application/octet-stream"
        filename = os.path.basename(target) or "download"
        disposition = "inline" if inline else "attachment"
        quoted_name = quote(filename)
        encoded_disposition = (
            f"{disposition}; filename=\"{self.safe_header_filename(filename)}\"; "
            f"filename*=UTF-8''{quoted_name}"
        )

        file_size = file_stat.st_size
        range_header = self.headers.get("Range")
        start = 0
        end = file_size - 1
        status = HTTPStatus.OK

        if range_header:
            parsed_range = self.parse_range(range_header, file_size)
            if parsed_range is None:
                self.send_response(HTTPStatus.REQUESTED_RANGE_NOT_SATISFIABLE)
                self.send_header("Content-Range", f"bytes */{file_size}")
                self.end_headers()
                return
            start, end = parsed_range
            status = HTTPStatus.PARTIAL_CONTENT

        try:
            handle = open(target, "rb")
        except OSError as exc:
            safe_error(self, HTTPStatus.FORBIDDEN, str(exc))
            return

        length = 0 if file_size == 0 else end - start + 1
        try:
            with handle:
                self.send_response(status)
                self.send_header("Content-Type", content_type)
                self.send_header("Content-Length", str(length))
                self.send_header("Accept-Ranges", "bytes")
                self.send_header("Content-Disposition", encoded_disposition)
                self.send_header("Cache-Control", "no-store")
                if status == HTTPStatus.PARTIAL_CONTENT:
                    self.send_header("Content-Range", f"bytes {start}-{end}/{file_size}")
                self.end_headers()

                if self.command == "HEAD":
                    return
                handle.seek(start)
                remaining = length
                while remaining > 0:
                    chunk = handle.read(min(COPY_CHUNK, remaining))
                    if not chunk:
                        break
                    self.wfile.write(chunk)
                    remaining -= len(chunk)
        except BrokenPipeError:
            return
        except OSError:
            return

    def api_directory_download(self, target, directory_stat):
        basename = os.path.basename(target.rstrip(os.sep)) or "root"
        filename = f"{basename}.zip"
        quoted_name = quote(filename)
        encoded_disposition = (
            f"attachment; filename=\"{self.safe_header_filename(filename)}\"; "
            f"filename*=UTF-8''{quoted_name}"
        )

        try:
            self.send_response(HTTPStatus.OK)
            self.send_header("Content-Type", ZIP_MIME)
            self.send_header("Content-Disposition", encoded_disposition)
            self.send_header("Cache-Control", "no-store")
            self.end_headers()

            if self.command == "HEAD":
                return

            with zipfile.ZipFile(
                self.wfile,
                mode="w",
                compression=zipfile.ZIP_DEFLATED,
                allowZip64=True,
            ) as archive:
                self.write_directory_archive(archive, target, basename, directory_stat)
        except BrokenPipeError:
            return
        except OSError:
            return

    def write_directory_archive(self, archive, root, root_name, directory_stat):
        root_info = zip_info_for_entry(zip_arcname(root_name, is_dir=True), directory_stat)
        archive.writestr(root_info, b"")

        errors = []
        self.write_archive_directory_contents(archive, root, "", root_name, errors)
        if errors:
            error_text = "Some entries could not be included:\n\n" + "\n".join(errors) + "\n"
            archive.writestr(
                zip_text_info(zip_arcname(root_name, "DOWNLOAD_ERRORS.txt")),
                error_text.encode("utf-8", "replace"),
            )

    def write_archive_directory_contents(self, archive, directory, relative_dir, root_name, errors):
        try:
            with os.scandir(directory) as iterator:
                entries = sorted(iterator, key=lambda entry: entry.name.lower())
        except OSError as exc:
            self.record_archive_error(errors, root_name, relative_dir, exc)
            return

        for entry in entries:
            relative_path = os.path.join(relative_dir, entry.name) if relative_dir else entry.name
            try:
                entry_lstat = entry.stat(follow_symlinks=False)
            except OSError as exc:
                self.record_archive_error(errors, root_name, relative_path, exc)
                continue

            mode = entry_lstat.st_mode
            if stat.S_ISDIR(mode):
                arcname = zip_arcname(root_name, relative_path, is_dir=True)
                archive.writestr(zip_info_for_entry(arcname, entry_lstat), b"")
                self.write_archive_directory_contents(
                    archive,
                    entry.path,
                    relative_path,
                    root_name,
                    errors,
                )
            elif stat.S_ISREG(mode):
                self.write_archive_file(archive, entry.path, root_name, relative_path, entry_lstat, errors)
            elif stat.S_ISLNK(mode):
                self.write_archive_symlink(archive, entry.path, root_name, relative_path, entry_lstat, errors)
            else:
                errors.append(f"{zip_arcname(root_name, relative_path)}: skipped special file")

    def write_archive_file(self, archive, path, root_name, relative_path, entry_lstat, errors):
        arcname = zip_arcname(root_name, relative_path)
        info = zip_info_for_entry(arcname, entry_lstat, zipfile.ZIP_DEFLATED)
        try:
            with open(path, "rb") as source, archive.open(info, "w") as destination:
                shutil.copyfileobj(source, destination, COPY_CHUNK)
        except OSError as exc:
            self.record_archive_error(errors, root_name, relative_path, exc)

    def write_archive_symlink(self, archive, path, root_name, relative_path, entry_lstat, errors):
        arcname = zip_arcname(root_name, relative_path)
        info = zip_info_for_entry(arcname, entry_lstat)
        try:
            link_target = os.readlink(path).encode("utf-8", "surrogateescape")
        except OSError as exc:
            self.record_archive_error(errors, root_name, relative_path, exc)
            return
        archive.writestr(info, link_target)

    @staticmethod
    def record_archive_error(errors, root_name, relative_path, exc):
        errors.append(f"{zip_arcname(root_name, relative_path)}: {exc}")

    def read_json_body(self):
        content_type = self.headers.get("Content-Type", "")
        if "application/json" not in content_type:
            safe_error(self, HTTPStatus.UNSUPPORTED_MEDIA_TYPE, "Expected application/json")
            return None

        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            safe_error(self, HTTPStatus.BAD_REQUEST, "Invalid Content-Length")
            return None

        if length <= 0:
            safe_error(self, HTTPStatus.BAD_REQUEST, "Missing request body")
            return None
        if length > JSON_BODY_LIMIT:
            safe_error(self, HTTPStatus.REQUEST_ENTITY_TOO_LARGE, "Request body is too large")
            return None

        try:
            raw = self.rfile.read(length)
            payload = json.loads(raw.decode("utf-8"))
        except (OSError, UnicodeDecodeError, json.JSONDecodeError) as exc:
            safe_error(self, HTTPStatus.BAD_REQUEST, str(exc))
            return None

        if not isinstance(payload, dict):
            safe_error(self, HTTPStatus.BAD_REQUEST, "JSON body must be an object")
            return None
        return payload

    def read_multipart_form(self, content_type, length):
        boundary = parse_multipart_boundary(content_type)
        boundary_line = b"--" + boundary
        final_boundary_line = boundary_line + b"--"
        remaining = length

        def read_line(limit):
            nonlocal remaining
            if remaining <= 0:
                return b""
            line = self.rfile.readline(min(limit, remaining))
            remaining -= len(line)
            return line

        def boundary_marker(line):
            stripped = strip_line_ending(line)
            if stripped == boundary_line:
                return "part"
            if stripped == final_boundary_line:
                return "final"
            return None

        first = read_line(MULTIPART_HEADER_LIMIT)
        marker = boundary_marker(first)
        if marker == "final":
            return {}, []
        if marker != "part":
            raise ValueError("Invalid multipart body")

        fields = {}
        files = []
        final = False

        try:
            while not final:
                headers = self.read_multipart_headers(read_line)
                params = dict(headers.get_params(header="content-disposition") or [])
                if params.get("form-data") is not None:
                    name = params.get("name")
                    filename = params.get("filename")
                else:
                    name = None
                    filename = None

                if filename is None:
                    value, final = self.read_multipart_field(read_line, boundary_marker)
                    if name:
                        fields.setdefault(name, []).append(value)
                else:
                    handle = tempfile.TemporaryFile("w+b")
                    try:
                        final = self.read_multipart_file(read_line, boundary_marker, handle)
                        if filename:
                            files.append(UploadedFile(filename, handle))
                        else:
                            handle.close()
                    except Exception:
                        handle.close()
                        raise
        except Exception:
            for uploaded in files:
                uploaded.file.close()
            raise

        return fields, files

    @staticmethod
    def read_multipart_headers(read_line):
        raw = bytearray()
        while True:
            line = read_line(MULTIPART_HEADER_LIMIT)
            if not line:
                raise ValueError("Unexpected end of multipart headers")
            if len(line) >= MULTIPART_HEADER_LIMIT and not line.endswith(b"\n"):
                raise ValueError("Multipart header line is too long")
            if line in (b"\r\n", b"\n"):
                break
            raw.extend(line)
            if len(raw) > MULTIPART_HEADER_LIMIT:
                raise ValueError("Multipart headers are too large")
        return BytesHeaderParser(policy=policy.default).parsebytes(bytes(raw))

    @staticmethod
    def read_multipart_field(read_line, boundary_marker):
        buffer = bytearray()
        final = FileBrowserHandler.read_multipart_part(
            read_line,
            boundary_marker,
            lambda chunk: FileBrowserHandler.append_form_field(buffer, chunk),
        )
        return buffer.decode("utf-8", errors="replace"), final

    @staticmethod
    def append_form_field(buffer, chunk):
        if len(buffer) + len(chunk) > FORM_FIELD_LIMIT:
            raise ValueError("Multipart field is too large")
        buffer.extend(chunk)

    @staticmethod
    def read_multipart_file(read_line, boundary_marker, handle):
        return FileBrowserHandler.read_multipart_part(read_line, boundary_marker, handle.write)

    @staticmethod
    def read_multipart_part(read_line, boundary_marker, write_chunk):
        pending = None
        while True:
            line = read_line(COPY_CHUNK)
            if not line:
                raise ValueError("Unexpected end of multipart body")

            marker = boundary_marker(line)
            if marker:
                if pending is not None:
                    write_chunk(strip_line_ending(pending))
                return marker == "final"

            if pending is not None:
                write_chunk(pending)
            pending = line

    @staticmethod
    def first_form_value(fields, name, default=""):
        values = fields.get(name)
        if not values:
            return default
        return values[0]

    @staticmethod
    def safe_header_filename(filename):
        escaped = filename.encode("ascii", "ignore").decode("ascii") or "download"
        return re.sub(r'["\\\r\n]', "_", escaped)

    @staticmethod
    def parse_range(header, size):
        match = re.match(r"bytes=(\d*)-(\d*)$", header.strip())
        if not match or size < 0:
            return None

        start_raw, end_raw = match.groups()
        if start_raw == "" and end_raw == "":
            return None
        if start_raw == "":
            suffix = int(end_raw)
            if suffix == 0:
                return None
            start = max(size - suffix, 0)
            end = size - 1
        else:
            start = int(start_raw)
            end = int(end_raw) if end_raw else size - 1

        if start >= size or end < start:
            return None
        return start, min(end, size - 1)


def parse_args():
    parser = argparse.ArgumentParser(description="Local web file browser")
    parser.add_argument("--host", default=os.environ.get("HOST", DEFAULT_HOST))
    parser.add_argument(
        "--port", type=int, default=int(os.environ.get("PORT", DEFAULT_PORT))
    )
    return parser.parse_args()


def main():
    args = parse_args()
    address = (args.host, args.port)
    server = ReusableThreadingHTTPServer(address, FileBrowserHandler)
    print(f"Serving local file browser on http://{args.host}:{args.port}", flush=True)
    print("Use Ctrl+C to stop.", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
