# read_excel() and excel_sheets() for .xlsx files, in base R.
#
# An .xlsx file is a zip of XML files: xl/workbook.xml lists the sheets,
# xl/sharedStrings.xml holds the text, xl/styles.xml tells which numbers are
# dates, and xl/worksheets/sheetN.xml holds the cells. The arguments follow
# readxl::read_excel(); the result is a data frame.

excel_sheets <- function(path) {
  book <- xlsx_open(path)
  on.exit(unlink(book$dir, recursive = TRUE))
  book$sheets$name
}

read_xlsx <- function(path, sheet = NULL, range = NULL, col_names = TRUE, col_types = NULL,
                      na = "", trim_ws = TRUE, skip = 0, n_max = Inf,
                      guess_max = min(1000, n_max), .name_repair = "unique") {
  read_excel(path, sheet, range, col_names, col_types, na, trim_ws, skip, n_max, guess_max, .name_repair)
}

read_xls <- function(path, ...) {
  stop("old .xls files can't be read in this app: open the file in Excel or LibreOffice, ",
       "save it as .xlsx and use read_excel()", call. = FALSE)
}

read_excel <- function(path, sheet = NULL, range = NULL, col_names = TRUE, col_types = NULL,
                       na = "", trim_ws = TRUE, skip = 0, n_max = Inf,
                       guess_max = min(1000, n_max), .name_repair = "unique") {
  # sheet given in range: "Sheet2!A1:C10"
  if (!is.null(range) && grepl("!", range, fixed = TRUE)) {
    sheet <- sub("^'?(.*?)'?!.*$", "\\1", range)
    range <- sub("^.*!", "", range)
  }
  book <- xlsx_open(path)
  on.exit(unlink(book$dir, recursive = TRUE))
  sheets <- book$sheets
  if (is.null(sheet)) sheet <- 1
  if (is.numeric(sheet)) {
    if (sheet < 1 || sheet > nrow(sheets))
      stop("sheet ", sheet, " doesn't exist: the file has ", nrow(sheets), " sheet(s)", call. = FALSE)
    s <- sheets[sheet, ]
  } else {
    i <- match(sheet, sheets$name)
    if (is.na(i)) stop("sheet '", sheet, "' not found. Sheets: ",
                       paste(sheets$name, collapse = ", "), call. = FALSE)
    s <- sheets[i, ]
  }
  cells <- xlsx_cells(book, s$target)

  # the part of the sheet to read
  if (!is.null(range)) {
    r <- cell_range(range)
    keep <- cells$row >= r[1] & cells$row <= r[3] & cells$col >= r[2] & cells$col <= r[4]
    cells <- cells[keep, , drop = FALSE]
    rows <- r[1]:r[3]; cols <- r[2]:r[4]
  } else {
    filled <- !is.na(cells$value)
    if (!any(filled)) return(data.frame())
    rmin <- min(cells$row[filled]) ; rmin <- max(rmin, skip + 1)
    filled <- filled & cells$row >= rmin
    if (!any(filled)) return(data.frame())
    rows <- min(cells$row[filled]):max(cells$row[filled])
    cols <- min(cells$col[filled]):max(cells$col[filled])
  }
  nr <- length(rows); nc <- length(cols)
  value <- matrix(NA_character_, nr, nc)
  kind <- matrix(NA_character_, nr, nc)
  i <- match(cells$row, rows); j <- match(cells$col, cols)
  ok <- !is.na(i) & !is.na(j)
  value[cbind(i[ok], j[ok])] <- cells$value[ok]
  kind[cbind(i[ok], j[ok])] <- cells$kind[ok]

  # column names
  if (isTRUE(col_names)) {
    nms <- if (nr) value[1, ] else character(nc)
    if (trim_ws) nms <- trimws(nms)
    value <- value[-1, , drop = FALSE]; kind <- kind[-1, , drop = FALSE]
  } else if (identical(col_names, FALSE)) {
    nms <- rep(NA_character_, nc)
  } else {
    nms <- as.character(col_names)
    if (length(nms) != nc) stop("col_names has ", length(nms), " names but the data has ", nc, " columns", call. = FALSE)
  }
  nms <- repair_names(nms, .name_repair)
  if (is.finite(n_max) && nrow(value) > n_max) {
    value <- value[seq_len(n_max), , drop = FALSE]; kind <- kind[seq_len(n_max), , drop = FALSE]
  }
  # trailing empty rows (inside a range or after skip) are dropped, as readxl does
  if (is.null(range)) {
    used <- which(rowSums(!is.na(value)) > 0)
    n <- if (length(used)) max(used) else 0
    value <- value[seq_len(n), , drop = FALSE]; kind <- kind[seq_len(n), , drop = FALSE]
  }

  # column types
  types <- if (is.null(col_types)) rep("guess", nc) else rep_len(col_types, nc)
  bad <- setdiff(types, c("guess", "skip", "text", "numeric", "logical", "date", "list"))
  if (length(bad)) stop("unknown col_types: ", paste(bad, collapse = ", "), call. = FALSE)
  out <- vector("list", nc)
  for (k in seq_len(nc)) {
    v <- value[, k]; t <- kind[, k]
    if (trim_ws) v[!is.na(t) & t == "text"] <- trimws(v[!is.na(t) & t == "text"])
    v[!is.na(v) & v %in% na] <- NA
    t[is.na(v)] <- NA
    type <- types[k]
    if (type == "guess") {
      seen <- t[seq_len(min(length(t), guess_max))]
      seen <- unique(seen[!is.na(seen)])
      type <- if (!length(seen)) "logical"
        else if (all(seen == "date")) "date"
        else if (all(seen %in% c("number", "date"))) "numeric"
        else if (all(seen == "bool")) "logical"
        else "text"
    }
    out[k] <- list(switch(type,
      skip = NULL,
      text = { x <- v; num <- !is.na(t) & t == "number"; x[num] <- as.character(as.numeric(v[num]))
               x[!is.na(t) & t == "bool"] <- ifelse(v[!is.na(t) & t == "bool"] == "1", "TRUE", "FALSE")
               d <- !is.na(t) & t == "date"; x[d] <- format(excel_date(as.numeric(v[d]), book$date1904)); x },
      numeric = { x <- suppressWarnings(as.numeric(ifelse(!is.na(t) & t == "bool", NA, v)))
                  if (any(!is.na(v) & is.na(x))) warning("column ", k, ": text cells read as NA", call. = FALSE)
                  x },
      logical = { x <- rep(NA, length(v)); b <- !is.na(t) & t == "bool"; x[b] <- v[b] == "1"
                  n <- !is.na(t) & t == "number"; x[n] <- as.numeric(v[n]) != 0
                  s <- !is.na(t) & t == "text"; x[s] <- as.logical(toupper(v[s])); x },
      date = { x <- rep(NA_real_, length(v)); d <- !is.na(t) & t %in% c("date", "number")
               x[d] <- as.numeric(v[d]); excel_date(x, book$date1904) },
      list = as.list(v)))
  }
  keep <- types != "skip"
  out <- out[keep]; names(out) <- nms[keep]
  as.data.frame(out, stringsAsFactors = FALSE, check.names = FALSE, optional = TRUE)
}

# ---------- reading the file ----------

xlsx_open <- function(path) {
  path <- path.expand(path)
  if (!file.exists(path)) stop("file not found: ", path, call. = FALSE)
  con <- file(path, "rb"); magic <- readBin(con, "raw", 4); close(con)
  if (identical(magic, as.raw(c(0xD0, 0xCF, 0x11, 0xE0)))) read_xls(path)
  if (!identical(magic, as.raw(c(0x50, 0x4B, 0x03, 0x04))))
    stop("this isn't an .xlsx file: ", basename(path), call. = FALSE)
  dir <- tempfile("xlsx")
  dir.create(dir)
  utils::unzip(path, exdir = dir)
  read <- function(p) xml_file(file.path(dir, p))
  wb <- read("xl/workbook.xml")
  if (is.null(wb)) stop("no workbook in ", basename(path), call. = FALSE)
  rels <- read("xl/_rels/workbook.xml.rels")
  rel_tags <- tags(rels, "Relationship")
  rel_id <- attr_of(rel_tags, "Id"); rel_target <- attr_of(rel_tags, "Target")
  sheet_tags <- tags(wb, "sheet")
  ids <- attr_of(sheet_tags, "r:id")
  target <- rel_target[match(ids, rel_id)]
  target <- ifelse(startsWith(target, "/"), sub("^/", "", target), paste0("xl/", target))
  sheets <- data.frame(name = xml_text(attr_of(sheet_tags, "name")), target = target, stringsAsFactors = FALSE)
  pr <- tags(wb, "workbookPr")
  date1904 <- length(pr) > 0 && attr_of(pr, "date1904")[1] %in% c("1", "true")
  # text of the cells
  sst <- read("xl/sharedStrings.xml")
  strings <- character()
  if (!is.null(sst)) {
    si <- regmatches(sst, gregexpr("(?s)<si\\b[^>]*?(?:/>|>.*?</si>)", sst, perl = TRUE))[[1]]
    si <- gsub("(?s)<rPh\\b.*?</rPh>", "", si, perl = TRUE)
    strings <- vapply(si, function(x) {
      t <- regmatches(x, gregexpr("(?s)<t\\b[^>]*?(?:/>|>.*?</t>)", x, perl = TRUE))[[1]]
      paste(sub("(?s)^<t\\b[^>]*?(?:/>|>)(.*?)(?:</t>)?$", "\\1", t, perl = TRUE), collapse = "")
    }, "", USE.NAMES = FALSE)
    strings <- xml_text(strings)
  }
  # which styles are dates
  styles <- read("xl/styles.xml")
  date_style <- logical()
  if (!is.null(styles)) {
    fmts <- tags(styles, "numFmt")
    custom <- setNames(xml_text(attr_of(fmts, "formatCode")), attr_of(fmts, "numFmtId"))
    xfs <- regmatches(styles, regexpr("(?s)<cellXfs\\b.*?</cellXfs>", styles, perl = TRUE))
    if (length(xfs)) {
      ids <- attr_of(tags(xfs, "xf"), "numFmtId")
      date_style <- vapply(ids, is_date_format, NA, custom = custom, USE.NAMES = FALSE)
    }
  }
  list(dir = dir, sheets = sheets, strings = strings, date_style = date_style, date1904 = date1904)
}

xml_file <- function(f) {
  if (!file.exists(f)) return(NULL)
  x <- readChar(f, file.info(f)$size, useBytes = TRUE)
  Encoding(x) <- "UTF-8"
  x
}
tags <- function(xml, name) {
  if (is.null(xml)) return(character())
  regmatches(xml, gregexpr(paste0("<", name, "\\b[^>]*>"), xml, perl = TRUE))[[1]]
}
attr_of <- function(tag, name) {
  m <- regmatches(tag, regexec(paste0("(?:^|\\s)", name, "=\"([^\"]*)\""), tag, perl = TRUE))
  vapply(m, function(z) if (length(z) > 1) z[2] else NA_character_, "")
}
# XML text: entities and Excel's _xHHHH_ escapes
xml_text <- function(x) {
  if (!length(x)) return(x)
  x <- gsub("&lt;", "<", x, fixed = TRUE); x <- gsub("&gt;", ">", x, fixed = TRUE)
  x <- gsub("&quot;", "\"", x, fixed = TRUE); x <- gsub("&apos;", "'", x, fixed = TRUE)
  unicode <- function(x, pattern, base) {
    hit <- grepl(pattern, x, perl = TRUE)
    x[hit] <- vapply(x[hit], function(s) {
      m <- gregexpr(pattern, s, perl = TRUE)
      regmatches(s, m) <- list(vapply(regmatches(s, m)[[1]], function(e) {
        code <- strtoi(gsub("[^0-9A-Fa-f]", "", sub("^&#x?|^_x", "", e)), base)
        if (is.na(code)) e else intToUtf8(code)
      }, ""))
      s
    }, "", USE.NAMES = FALSE)
    x
  }
  x <- unicode(x, "&#x[0-9A-Fa-f]+;", 16L)
  x <- unicode(x, "&#[0-9]+;", 10L)
  x <- unicode(x, "_x[0-9A-Fa-f]{4}_", 16L)
  x <- gsub("&amp;", "&", x, fixed = TRUE)
  Encoding(x) <- "UTF-8"
  x
}

# Built-in date formats are 14-22 and 45-47 (and 27-36, 50-58 in East Asian Excel);
# a custom format is a date if it has d, m, y, h or s outside quotes, brackets and escapes.
is_date_format <- function(id, custom) {
  if (is.na(id)) return(FALSE)
  n <- as.integer(id)
  if (n %in% c(14:22, 27:36, 45:47, 50:58)) return(TRUE)
  code <- custom[id]
  if (is.na(code)) return(FALSE)
  code <- gsub("\"[^\"]*\"|\\\\.|\\[[^]]*\\]|_.|\\*.", "", code)
  grepl("[dmyhs]", code, ignore.case = TRUE) && !grepl("^[#0.,%E+-]*$", code)
}

excel_date <- function(x, date1904 = FALSE) {
  origin <- if (date1904) "1904-01-01" else "1899-12-30"
  as.POSIXct(round(x * 86400, 3), origin = origin, tz = "UTC")
}

# "B3:D10" -> c(first row, first col, last row, last col)
cell_range <- function(range) {
  p <- toupper(strsplit(range, ":", fixed = TRUE)[[1]])
  if (length(p) == 1) p <- c(p, p)
  rc <- vapply(p, function(a) {
    col <- gsub("[0-9]", "", a); row <- gsub("[^0-9]", "", a)
    if (!nzchar(col) || !nzchar(row)) stop("range must look like \"A1:D20\"", call. = FALSE)
    c(as.numeric(row), col_number(col))
  }, numeric(2))
  c(rc[1, 1], rc[2, 1], rc[1, 2], rc[2, 2])
}
col_number <- function(letters) {
  vapply(strsplit(letters, ""), function(ch) sum((match(ch, LETTERS)) * 26^(rev(seq_along(ch)) - 1)), 0)
}

# Cells of a sheet: row, col, value (as text) and kind (number, date, text, bool).
xlsx_cells <- function(book, target) {
  xml <- xml_file(file.path(book$dir, target))
  if (is.null(xml)) stop("sheet file missing: ", target, call. = FALSE)
  data <- regmatches(xml, regexpr("(?s)<sheetData\\b[^>]*?(?:/>|>.*?</sheetData>)", xml, perl = TRUE))
  empty <- data.frame(row = integer(), col = numeric(), value = character(), kind = character(), stringsAsFactors = FALSE)
  if (!length(data)) return(empty)
  cells <- regmatches(data, gregexpr("(?s)<c\\b[^>]*?(?:/>|>.*?</c>)", data, perl = TRUE))[[1]]
  if (!length(cells)) return(empty)
  head <- sub("(?s)^(<c\\b[^>]*?)/?>.*$", "\\1", cells, perl = TRUE)
  ref <- attr_of(head, "r"); type <- attr_of(head, "t"); style <- attr_of(head, "s")
  if (anyNA(ref)) {
    # cells without a reference: number them along their rows
    rows <- regmatches(data, gregexpr("(?s)<row\\b[^>]*?(?:/>|>.*?</row>)", data, perl = TRUE))[[1]]
    rnum <- as.integer(attr_of(sub("(?s)^(<row\\b[^>]*>).*$", "\\1", rows, perl = TRUE), "r"))
    rnum[is.na(rnum)] <- seq_along(rnum)[is.na(rnum)]
    per_row <- lengths(regmatches(rows, gregexpr("(?s)<c\\b[^>]*?(?:/>|>.*?</c>)", rows, perl = TRUE)))
    row <- rep(rnum, per_row)
    col <- unlist(lapply(per_row, seq_len))
    has <- !is.na(ref)
    row[has] <- as.integer(gsub("[^0-9]", "", ref[has])); col[has] <- col_number(gsub("[0-9]", "", ref[has]))
  } else {
    row <- as.integer(gsub("[^0-9]", "", ref)); col <- col_number(gsub("[0-9]", "", ref))
  }
  v <- ifelse(grepl("<v>", cells, fixed = TRUE), sub("(?s)^.*?<v>(.*?)</v>.*$", "\\1", cells, perl = TRUE), NA_character_)
  inline <- grepl("<is>", cells, fixed = TRUE)
  if (any(inline)) v[inline] <- vapply(cells[inline], function(x) {
    t <- regmatches(x, gregexpr("(?s)<t\\b[^>]*?(?:/>|>.*?</t>)", x, perl = TRUE))[[1]]
    paste(sub("(?s)^<t\\b[^>]*?(?:/>|>)(.*?)(?:</t>)?$", "\\1", t, perl = TRUE), collapse = "")
  }, "", USE.NAMES = FALSE)
  type[is.na(type)] <- "n"
  kind <- rep("number", length(cells))
  value <- v
  s <- type == "s"; value[s] <- book$strings[as.integer(v[s]) + 1]; kind[s] <- "text"
  txt <- type %in% c("str", "inlineStr"); value[txt] <- xml_text(v[txt]); kind[txt] <- "text"
  b <- type == "b"; kind[b] <- "bool"
  e <- type == "e"; value[e] <- NA
  d <- type == "d"
  if (any(d)) {   # ISO dates: turn them into Excel serial numbers
    when <- as.POSIXct(sub("Z$", "", v[d]), tz = "UTC", tryFormats = c("%Y-%m-%dT%H:%M:%OS", "%Y-%m-%d"))
    value[d] <- as.character(as.numeric(when) / 86400 + if (book$date1904) 24107 else 25569)
    kind[d] <- "date"
  }
  is_num <- type == "n" & !is.na(value)
  si <- as.integer(style) + 1
  dated <- is_num & !is.na(si) & si <= length(book$date_style) & book$date_style[pmax(1, si)]
  kind[dated] <- "date"
  kind[is.na(value)] <- NA
  data.frame(row = row, col = col, value = value, kind = kind, stringsAsFactors = FALSE)
}

# Column names as readxl gives them: empty ones become "...3", repeated ones "x...2".
repair_names <- function(nms, how = "unique") {
  n <- length(nms)
  nms[is.na(nms)] <- ""
  if (identical(how, "minimal")) return(nms)
  if (identical(how, "universal")) return(make.names(nms, unique = TRUE))
  pos <- seq_len(n)
  dup <- nms %in% nms[duplicated(nms)] & nzchar(nms)
  nms[dup] <- paste0(nms[dup], "...", pos[dup])
  nms[!nzchar(nms)] <- paste0("...", pos[!nzchar(nms)])
  nms
}
