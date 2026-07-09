# File Browser

A small local web file browser written with Python's standard library.

It serves a browser UI for navigating the local filesystem, previewing files,
downloading files, editing small UTF-8 text files, and deleting regular files,
folders, or symlinks after a `yes` confirmation.
It can also upload files or whole folders from the browser and create files or
folders in the current directory, plus rename or move files and folders.

## Features

- Browse directories from the web UI
- Filter directory entries
- View disk usage for the current filesystem
- Preview text, Markdown, image, audio, video, and PDF files
- Open previews in draggable floating windows for side-by-side viewing
- Download files, or download a whole folder as a ZIP archive
- Open raw files
- Upload one or more files, or a whole folder, into the current directory with
  progress feedback
- Create folders
- Create empty files with custom extensions and edit them immediately
- Rename and move files or folders
- Edit UTF-8 text files up to 1 MB
- Delete regular files, folders, and symlinks after typing `yes`
- No third-party Python dependencies

## Security

This tool has no authentication and can read, create, upload, edit, and delete
files that the server process can access. By default it binds to `127.0.0.1`.

Do not expose it on a public network or bind it to `0.0.0.0` unless you put a
trusted authentication and access-control layer in front of it.

## Requirements

- Python 3.10+

## Run

```bash
python3 app.py
```

Then open:

```text
http://127.0.0.1:2222/
```

You can override the host and port:

```bash
python3 app.py --host 127.0.0.1 --port 2222
```

or:

```bash
HOST=127.0.0.1 PORT=2222 python3 app.py
```

## Development

The project is intentionally dependency-free:

```bash
python3 -m py_compile app.py
```

## License

MIT
