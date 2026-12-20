//! Scanner de la catégorie Lecture : parcourt récursivement les dossiers
//! d'une bibliothèque et y détecte des LIVRES — archive (.cbz/.zip), livre
//! numérique (.epub/.pdf), sous-dossier contenant des images, ou images en
//! vrac à la racine.
//! Les couvertures sont extraites au scan (JPEG ~600 px) dans
//! `<data_dir>/cache/reading/covers/` ; les pages, elles, ne sont extraites
//! qu'à la lecture (cache paresseux par fenêtre, voir commands::reading).
use crate::db::repositories::reading_repository::{self, NewBookData};
use rusqlite::Connection;
use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::io::Read;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Emitter};
use walkdir::WalkDir;

#[derive(Clone, Serialize)]
pub struct ReadingScanSummary {
    pub added: u64,
    pub updated: u64,
    pub removed: u64,
    pub failed: u64,
}

const IMAGE_EXTS: &[&str] = &["jpg", "jpeg", "png", "webp", "gif", "bmp", "avif"];
const ARCHIVE_EXTS: &[&str] = &["cbz", "zip"];

pub fn is_image_name(name: &str) -> bool {
    let lower = name.to_lowercase();
    IMAGE_EXTS.iter().any(|e| lower.ends_with(&format!(".{e}")))
}

/// Purge les fichiers mis en cache (couverture + pages extraites) d'un livre.
pub fn purge_book_cache(data_dir: &Path, book_id: i64) {
    let reading_cache = data_dir.join("cache").join("reading");
    let pages_dir = reading_cache.join("pages").join(book_id.to_string());
    if pages_dir.exists() {
        let _ = std::fs::remove_dir_all(&pages_dir);
    }
    let covers_dir = reading_cache.join("covers");
    for ext in ["jpg", "png", "webp", "avif"] {
        let cover_file = covers_dir.join(format!("book_{book_id}.{ext}"));
        if cover_file.exists() {
            let _ = std::fs::remove_file(&cover_file);
        }
    }
}

/// Tri « naturel » : les suites de chiffres comparées numériquement
/// (page2 < page10) — même besoin que media_repository.
pub fn natural_cmp(a: &str, b: &str) -> std::cmp::Ordering {
    let mut ai = 0usize;
    let mut bi = 0usize;
    let ab = a.as_bytes();
    let bb = b.as_bytes();
    while ai < ab.len() && bi < bb.len() {
        let ca = ab[ai] as char;
        let cb = bb[bi] as char;
        if ca.is_ascii_digit() && cb.is_ascii_digit() {
            let mut an = String::new();
            while ai < ab.len() && (ab[ai] as char).is_ascii_digit() { an.push(ab[ai] as char); ai += 1; }
            let mut bn = String::new();
            while bi < bb.len() && (bb[bi] as char).is_ascii_digit() { bn.push(bb[bi] as char); bi += 1; }
            let at = an.trim_start_matches('0');
            let bt = bn.trim_start_matches('0');
            match at.len().cmp(&bt.len()).then_with(|| at.cmp(bt)) {
                std::cmp::Ordering::Equal => {}
                other => return other,
            }
        } else {
            match ca.to_lowercase().cmp(cb.to_lowercase()) {
                std::cmp::Ordering::Equal => { ai += 1; bi += 1; }
                other => return other,
            }
        }
    }
    ab.len().cmp(&bb.len())
}

/// Noms des entrées image d'une archive, triés en ordre de lecture.
pub fn zip_image_entries(path: &Path) -> Result<Vec<String>, String> {
    let file = std::fs::File::open(path).map_err(|e| e.to_string())?;
    let mut archive = zip::ZipArchive::new(file).map_err(|e| e.to_string())?;
    let mut names: Vec<String> = Vec::new();
    for i in 0..archive.len() {
        if let Ok(entry) = archive.by_index(i) {
            let name = entry.name().to_string();
            if !entry.is_dir() && is_image_name(&name) {
                names.push(name);
            }
        }
    }
    names.sort_by(|a, b| natural_cmp(a, b));
    Ok(names)
}

/// Octets d'une entrée d'archive (page ou couverture).
pub fn read_zip_entry(path: &Path, name: &str) -> Result<Vec<u8>, String> {
    let file = std::fs::File::open(path).map_err(|e| e.to_string())?;
    let mut archive = zip::ZipArchive::new(file).map_err(|e| e.to_string())?;
    let mut entry = archive.by_name(name).map_err(|e| e.to_string())?;
    let mut buf = Vec::new();
    std::io::Read::read_to_end(&mut entry, &mut buf).map_err(|e| e.to_string())?;
    Ok(buf)
}

/// Pages d'un livre « dossier » : images directes, tri naturel.
pub fn folder_images(dir: &Path) -> Result<Vec<PathBuf>, String> {
    let mut out: Vec<PathBuf> = std::fs::read_dir(dir)
        .map_err(|e| e.to_string())?
        .filter_map(|e| e.ok())
        .map(|e| e.path())
        .filter(|p| p.is_file() && p.file_name().map(|n| is_image_name(&n.to_string_lossy())).unwrap_or(false))
        .collect();
    out.sort_by(|a, b| natural_cmp(&a.file_name().unwrap_or_default().to_string_lossy(), &b.file_name().unwrap_or_default().to_string_lossy()));
    Ok(out)
}

/// Extrait un attribut XML simple `attr="..."` ou `attr='...'` dans une balise.
fn xml_attr<'a>(tag: &'a str, attr: &str) -> Option<&'a str> {
    for quote in ['"', '\''] {
        let pattern = format!("{attr}={quote}");
        if let Some(pos) = tag.find(&pattern) {
            let rest = &tag[pos + pattern.len()..];
            if let Some(end) = rest.find(quote) {
                return Some(&rest[..end]);
            }
        }
    }
    None
}

fn resolve_zip_rel(base_dir: &str, href: &str) -> String {
    let decoded = href.split('#').next().unwrap_or(href).replace("%20", " ");
    let combined = if base_dir.is_empty() {
        decoded
    } else {
        format!("{base_dir}/{decoded}")
    };
    let mut parts: Vec<&str> = Vec::new();
    for seg in combined.split(['/', '\\']) {
        match seg {
            "" | "." => {}
            ".." => {
                parts.pop();
            }
            s => parts.push(s),
        }
    }
    parts.join("/")
}

/// Extrait le nombre de chapitres (spine) et la couverture éventuelle d'un EPUB.
fn epub_metadata(path: &Path) -> (i64, Option<(Vec<u8>, String)>) {
    let Ok(file) = std::fs::File::open(path) else {
        return (1, None);
    };
    let Ok(mut archive) = zip::ZipArchive::new(file) else {
        return (1, None);
    };

    let mut all_names: Vec<String> = Vec::with_capacity(archive.len());
    for i in 0..archive.len() {
        if let Ok(entry) = archive.by_index(i) {
            if !entry.is_dir() {
                all_names.push(entry.name().to_string());
            }
        }
    }

    let read_entry_str = |arch: &mut zip::ZipArchive<std::fs::File>, target: &str| -> Option<String> {
        let exact = all_names
            .iter()
            .find(|n| n.eq_ignore_ascii_case(target))?
            .clone();
        let mut e = arch.by_name(&exact).ok()?;
        let mut s = String::new();
        e.read_to_string(&mut s).ok()?;
        Some(s)
    };

    let opf_path = read_entry_str(&mut archive, "META-INF/container.xml")
        .and_then(|xml| xml_attr(&xml, "full-path").map(|s| s.to_string()))
        .or_else(|| {
            all_names
                .iter()
                .find(|n| n.to_lowercase().ends_with(".opf"))
                .cloned()
        });

    let mut spine_count = 0i64;
    let mut cover_rel: Option<String> = None;
    let mut opf_dir = String::new();

    if let Some(ref opf) = opf_path {
        if let Some(idx) = opf.rfind('/') {
            opf_dir = opf[..idx].to_string();
        }
        if let Some(opf_xml) = read_entry_str(&mut archive, opf) {
            spine_count = opf_xml.matches("<itemref").count() as i64;

            // Cherche d'abord <meta name="cover" content="..."/>
            let mut cover_id: Option<String> = None;
            let mut items: Vec<(String, String, String)> = Vec::new();
            for chunk in opf_xml.split('<') {
                let lower = chunk.to_lowercase();
                if lower.starts_with("meta") {
                    if let (Some(name), Some(content)) = (xml_attr(chunk, "name"), xml_attr(chunk, "content")) {
                        if name.eq_ignore_ascii_case("cover") {
                            cover_id = Some(content.to_string());
                        }
                    }
                } else if lower.starts_with("item") && !lower.starts_with("itemref") {
                    let id = xml_attr(chunk, "id").unwrap_or_default().to_string();
                    let href = xml_attr(chunk, "href").unwrap_or_default().to_string();
                    let props = xml_attr(chunk, "properties").unwrap_or_default().to_string();
                    if props.split_whitespace().any(|p| p == "cover-image") && !href.is_empty() {
                        cover_rel = Some(href.clone());
                    }
                    if !href.is_empty() {
                        items.push((id, href, props));
                    }
                }
            }
            if cover_rel.is_none() {
                if let Some(cid) = cover_id {
                    cover_rel = items
                        .into_iter()
                        .find(|(id, _, _)| id == &cid)
                        .map(|(_, href, _)| href);
                }
            }
        }
    }

    if spine_count == 0 {
        spine_count = all_names
            .iter()
            .filter(|n| {
                let l = n.to_lowercase();
                l.ends_with(".xhtml") || l.ends_with(".html") || l.ends_with(".htm")
            })
            .count() as i64;
    }

    let cover_target = cover_rel
        .map(|h| resolve_zip_rel(&opf_dir, &h))
        .or_else(|| {
            all_names
                .iter()
                .filter(|n| is_image_name(n) && n.to_lowercase().contains("cover"))
                .min_by(|a, b| natural_cmp(a, b))
                .cloned()
        })
        .or_else(|| {
            all_names
                .iter()
                .filter(|n| is_image_name(n))
                .min_by(|a, b| natural_cmp(a, b))
                .cloned()
        });

    let cover_data = cover_target.and_then(|target| {
        let exact = all_names
            .iter()
            .find(|n| n.eq_ignore_ascii_case(&target))?
            .clone();
        let ext = exact.rsplit('.').next().unwrap_or("jpg").to_lowercase();
        let mut entry = archive.by_name(&exact).ok()?;
        let mut buf = Vec::new();
        entry.read_to_end(&mut buf).ok()?;
        Some((buf, ext))
    });

    (spine_count.max(1), cover_data)
}

/// Estimation rapide du nombre de pages d'un PDF via les balises `/Count N`
/// sans charger tout le fichier en mémoire (le lecteur raffinera à l'ouverture).
fn pdf_rough_page_count(path: &Path) -> i64 {
    let Ok(mut file) = std::fs::File::open(path) else {
        return 0;
    };
    let len = file.metadata().map(|m| m.len()).unwrap_or(0);
    let mut sample = Vec::new();
    let chunk = 256 * 1024u64;
    let mut head = vec![0u8; (len.min(chunk)) as usize];
    if file.read_exact(&mut head).is_ok() {
        sample.extend_from_slice(&head);
    }
    if len > chunk {
        use std::io::Seek;
        let tail_start = len.saturating_sub(chunk);
        if file.seek(std::io::SeekFrom::Start(tail_start)).is_ok() {
            let mut tail = Vec::new();
            if file.read_to_end(&mut tail).is_ok() {
                sample.extend_from_slice(&tail);
            }
        }
    }
    let text = String::from_utf8_lossy(&sample);
    let mut best = 0i64;
    let mut rest = text.as_ref();
    while let Some(pos) = rest.find("/Count") {
        let after = &rest[pos + 6..];
        let trimmed = after.trim_start();
        let digits: String = trimmed.chars().take_while(|c| c.is_ascii_digit()).collect();
        if let Ok(n) = digits.parse::<i64>() {
            if n > best && n < 100_000 {
                best = n;
            }
        }
        rest = after;
    }
    best
}

fn save_cover_bytes(bytes: &[u8], ext_hint: &str, book_id: i64, data_dir: &Path) -> Option<String> {
    let dest_dir = data_dir.join("cache").join("reading").join("covers");
    std::fs::create_dir_all(&dest_dir).ok()?;
    if let Ok(img) = image::load_from_memory(bytes) {
        let scaled = img.resize(600, 900, image::imageops::FilterType::Triangle);
        let dest = dest_dir.join(format!("book_{book_id}.jpg"));
        scaled.save_with_format(&dest, image::ImageFormat::Jpeg).ok()?;
        return Some(dest.to_string_lossy().to_string());
    }
    if ext_hint.eq_ignore_ascii_case("avif") {
        let dest = dest_dir.join(format!("book_{book_id}.avif"));
        std::fs::write(&dest, bytes).ok()?;
        return Some(dest.to_string_lossy().to_string());
    }
    None
}

/// Extrait et met en cache la couverture (première page) d'un livre.
fn extract_cover(book_path: &Path, format: &str, book_id: i64, data_dir: &Path) -> Option<String> {
    match format {
        "folder" => {
            let first = folder_images(book_path).ok()?.into_iter().next()?;
            let ext = first
                .extension()
                .map(|e| e.to_string_lossy().to_lowercase())
                .unwrap_or_else(|| "jpg".into());
            let bytes = std::fs::read(first).ok()?;
            save_cover_bytes(&bytes, &ext, book_id, data_dir)
        }
        "epub" => {
            let (_, cover) = epub_metadata(book_path);
            let (bytes, ext) = cover?;
            save_cover_bytes(&bytes, &ext, book_id, data_dir)
        }
        "pdf" => None,
        _ => {
            let first = zip_image_entries(book_path).ok()?.into_iter().next()?;
            let ext = first.rsplit('.').next().unwrap_or("jpg").to_lowercase();
            let bytes = read_zip_entry(book_path, &first).ok()?;
            save_cover_bytes(&bytes, &ext, book_id, data_dir)
        }
    }
}

fn emit_progress(app: &AppHandle, library_id: i64, phase: &str, processed: u64, total: u64, current: &str) {
    let _ = app.emit(
        "reading:scan-progress",
        serde_json::json!({ "library_id": library_id, "phase": phase, "processed": processed, "total": total, "current": current }),
    );
}

fn is_hidden_entry(entry: &walkdir::DirEntry) -> bool {
    if entry.depth() == 0 {
        return false;
    }
    let name = entry.file_name().to_string_lossy();
    name.starts_with('.') || name == "__MACOSX" || name == "@eaDir"
}

fn folder_book_title(root: &Path, dir: &Path) -> String {
    if dir == root {
        return root
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
            .unwrap_or_else(|| "Book".to_string());
    }
    if let Ok(rel) = dir.strip_prefix(root) {
        let parts: Vec<String> = rel
            .components()
            .map(|c| c.as_os_str().to_string_lossy().to_string())
            .collect();
        if !parts.is_empty() {
            return parts.join(" · ");
        }
    }
    dir.file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_else(|| "Book".to_string())
}

pub fn scan_library(
    conn: &Connection,
    library_id: i64,
    data_dir: &Path,
    app: &AppHandle,
) -> Result<ReadingScanSummary, String> {
    let folders = reading_repository::list_folders_by_library(conn, library_id).map_err(|e| e.to_string())?;
    let mut summary = ReadingScanSummary { added: 0, updated: 0, removed: 0, failed: 0 };

    struct Target {
        folder_id: i64,
        path: PathBuf,
        file_name: String,
        title: String,
        format: &'static str,
        size: i64,
        modified: String,
    }

    let mut targets: Vec<Target> = Vec::new();
    let mut seen_target_paths: HashSet<String> = HashSet::new();

    for folder in &folders {
        let root = PathBuf::from(&folder.path);
        if !root.is_dir() {
            continue;
        }
        let walker = WalkDir::new(&root)
            .follow_links(false)
            .into_iter()
            .filter_entry(|e| !is_hidden_entry(e));

        for entry in walker.filter_map(|e| e.ok()) {
            let path = entry.path().to_path_buf();
            let path_key = path.to_string_lossy().to_string();
            let Ok(meta) = entry.metadata() else { continue; };
            let modified = meta
                .modified()
                .ok()
                .map(|t| chrono::DateTime::<chrono::Utc>::from(t).to_rfc3339())
                .unwrap_or_default();

            if entry.file_type().is_dir() {
                if folder_images(&path).map(|v| !v.is_empty()).unwrap_or(false)
                    && seen_target_paths.insert(path_key)
                {
                    let file_name = path
                        .file_name()
                        .map(|n| n.to_string_lossy().to_string())
                        .unwrap_or_default();
                    let title = folder_book_title(&root, &path);
                    targets.push(Target {
                        folder_id: folder.id,
                        path,
                        file_name,
                        title,
                        format: "folder",
                        size: meta.len() as i64,
                        modified,
                    });
                }
            } else if let Some(ext) = path.extension().map(|e| e.to_string_lossy().to_lowercase()) {
                let format = if ext == "cbz" {
                    Some("cbz")
                } else if ext == "zip" {
                    Some("zip")
                } else if ext == "epub" {
                    Some("epub")
                } else if ext == "pdf" {
                    Some("pdf")
                } else {
                    None
                };
                if let Some(format) = format {
                    if ARCHIVE_EXTS.contains(&ext.as_str()) || format == "epub" || format == "pdf" {
                        if seen_target_paths.insert(path_key) {
                            let file_name = path
                                .file_name()
                                .map(|n| n.to_string_lossy().to_string())
                                .unwrap_or_default();
                            let title = path
                                .file_stem()
                                .map(|s| s.to_string_lossy().to_string())
                                .unwrap_or_else(|| file_name.clone());
                            targets.push(Target {
                                folder_id: folder.id,
                                path,
                                file_name,
                                title,
                                format,
                                size: meta.len() as i64,
                                modified,
                            });
                        }
                    }
                }
            }
        }
    }

    let total = targets.len() as u64;
    emit_progress(app, library_id, "scan", 0, total, "");
    let mut seen_by_folder: HashMap<i64, HashSet<String>> = HashMap::new();

    for (idx, target) in targets.iter().enumerate() {
        let path_str = target.path.to_string_lossy().to_string();
        seen_by_folder
            .entry(target.folder_id)
            .or_default()
            .insert(path_str.clone());
        emit_progress(app, library_id, "scan", idx as u64, total, &target.file_name);

        let existing = reading_repository::get_existing_book_meta(conn, &path_str)
            .map_err(|e| e.to_string())?;
        let unchanged = existing.as_ref().map(|(_, old_mod, old_size, _, old_pages)| {
            old_mod == &target.modified
                && *old_size == target.size
                && (target.format == "pdf" || *old_pages > 0)
        }).unwrap_or(false);

        let mut epub_cover_cache: Option<(Vec<u8>, String)> = None;
        let page_count: i64 = if unchanged {
            existing.as_ref().map(|m| m.4).unwrap_or(0)
        } else {
            match target.format {
                "folder" => folder_images(&target.path).map(|v| v.len() as i64).unwrap_or(0),
                "epub" => {
                    let (count, cover) = epub_metadata(&target.path);
                    epub_cover_cache = cover;
                    count
                }
                "pdf" => pdf_rough_page_count(&target.path),
                _ => zip_image_entries(&target.path).map(|v| v.len() as i64).unwrap_or(0),
            }
        };

        if page_count == 0 && target.format != "pdf" {
            summary.failed += 1;
            continue;
        }

        let (book_id, is_new) = reading_repository::upsert_book(conn, library_id, target.folder_id, &NewBookData {
            path: &path_str,
            file_name: &target.file_name,
            format: target.format,
            title: &target.title,
            page_count,
            cover_path: None,
            size_bytes: target.size,
            modified_at: &target.modified,
        }).map_err(|e| e.to_string())?;

        if is_new {
            summary.added += 1;
        } else {
            summary.updated += 1;
        }

        let has_valid_cover = existing
            .as_ref()
            .and_then(|m| m.3.as_ref())
            .map(|c| Path::new(c).exists())
            .unwrap_or(false);

        if is_new || !unchanged || !has_valid_cover {
            let cover = if let Some((bytes, ext)) = epub_cover_cache {
                save_cover_bytes(&bytes, &ext, book_id, data_dir)
            } else {
                extract_cover(&target.path, target.format, book_id, data_dir)
            };
            if let Some(cover) = cover {
                let _ = conn.execute(
                    "UPDATE reading_books SET cover_path = ?1 WHERE id = ?2",
                    rusqlite::params![cover, book_id],
                );
            }
        }
    }

    for folder in &folders {
        let folder_seen = seen_by_folder.remove(&folder.id).unwrap_or_default();
        let removed_ids = reading_repository::mark_missing_books(conn, folder.id, &folder_seen)
            .map_err(|e| e.to_string())?;
        for book_id in &removed_ids {
            purge_book_cache(data_dir, *book_id);
        }
        summary.removed += removed_ids.len() as u64;
    }

    emit_progress(app, library_id, "done", total, total, "");
    Ok(summary)
}