# AO3 to EPUB

Turns an Archive of Our Own **HTML download** into an **EPUB** you can read in the Kindle app or on a Kindle.
It is a static web page: all the work happens in your browser, and nothing is uploaded anywhere.

## Put it online (GitHub Pages, free)

From Safari on an iPhone or iPad, or any browser:

1. On GitHub, tap **+** then **New repository**. Name it something like `ao3-epub`, set it to **Public**, and create it.
2. Tap **uploading an existing file** (on the empty repo page) and add every file from this folder: `index.html`, `converter.js`, `jszip.min.js`, `manifest.webmanifest`, `icon-180.png`, `icon-512.png`, and this README. Commit.
3. Go to **Settings > Pages**. Under *Build and deployment*, set Source to **Deploy from a branch**, choose `main` and `/ (root)`, and save.
4. After a minute or two the page is live at `https://YOUR-USERNAME.github.io/ao3-epub/`.
5. Open it in Safari, tap **Share > Add to Home Screen**.

A public repo means the page is public, but it only contains the converter. Your fics never touch it.

## Using it

1. On AO3, open a work, tap **Download**, choose **HTML**.
2. Open the converter, tap **Choose HTML file(s)**, pick the file (several at once works).
3. Tap **Share to Kindle** and pick the Kindle app, or **Save EPUB** to keep it in Files.

## Options

- **Fix scrambled text**: some works hide text behind invisible characters, reversed runs and look-alike letters. This restores plain text so the book reads properly in an e-reader. Turn it off to leave the text exactly as downloaded.
- **Embed illustrations**: tries to download linked images into the book. Many image sites block this from a web page, so some images may be replaced by a tappable "open image online" link.

## What it keeps

Title, author, tags and stats on a title page; a cover; one file per chapter with a table of contents; chapter summaries and notes; end notes; series info and tags as book metadata (Calibre and Kindle libraries can use them).

## Notes

- Built to personal-use scale: a 660,000-word, 86-chapter work converts in a couple of seconds on a computer.
- Output validates with EPUBCheck (EPUB 3, with an NCX table of contents for older Kindle apps).
- Third-party code: [JSZip](https://stuk.github.io/jszip/) 3.10.1 (MIT license), included as `jszip.min.js`.
- Please don't redistribute converted works. The stories belong to their authors.
