#!/usr/bin/env python3
import argparse
import json
import mimetypes
import os
import posixpath
import re
import shutil
import stat
import sys
from datetime import datetime, timezone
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


def normalize_path(value):
    if not value:
        return "/"
    value = unquote(value)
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
        else:
            safe_error(self, HTTPStatus.NOT_FOUND, "Not found")

    def dispatch(self):
        parsed = urlparse(self.path)
        query = parse_qs(parsed.query, keep_blank_values=True)
        path = parsed.path

        if path == "/api/list":
            self.api_list(query)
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
                                "mtimeNs": item_lstat.st_mtime_ns,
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
            "mtimeNs": file_stat.st_mtime_ns,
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
                "mtimeNs": updated.st_mtime_ns,
                "mode": human_mode(updated.st_mode),
                "uid": updated.st_uid,
                "gid": updated.st_gid,
            },
        )

    def api_delete(self):
        body = self.read_json_body()
        if body is None:
            return

        target = normalize_path(body.get("path", ""))
        confirm_name = body.get("confirmName")
        basename = os.path.basename(target)

        if not basename or confirm_name != basename:
            safe_error(self, HTTPStatus.BAD_REQUEST, "File name confirmation did not match")
            return

        try:
            file_lstat = os.lstat(target)
        except OSError as exc:
            safe_error(self, HTTPStatus.NOT_FOUND, str(exc))
            return

        if not (stat.S_ISREG(file_lstat.st_mode) or stat.S_ISLNK(file_lstat.st_mode)):
            safe_error(self, HTTPStatus.BAD_REQUEST, "Only regular files and symlinks can be deleted")
            return

        try:
            os.unlink(target)
        except OSError as exc:
            safe_error(self, HTTPStatus.FORBIDDEN, str(exc))
            return

        safe_json(
            self,
            {
                "ok": True,
                "path": target,
                "parent": os.path.dirname(target.rstrip("/")) or "/",
            },
        )

    def api_file(self, query, inline):
        target = normalize_path(query_value(query, "path", ""))
        try:
            file_stat = os.stat(target)
        except OSError as exc:
            safe_error(self, HTTPStatus.NOT_FOUND, str(exc))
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
    server = ThreadingHTTPServer(address, FileBrowserHandler)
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
