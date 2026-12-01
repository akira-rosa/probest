# Levene's test for homogeneity of variance across groups: an analysis of variance
# of the absolute deviations from each group's center (the median by default,
# the Brown-Forsythe version; center = mean gives Levene's original test).
leveneTest <- function(y, ...) UseMethod("leveneTest")

leveneTest.default <- function(y, group, center = median, ...) {
  if (!is.numeric(y)) stop(deparse(substitute(y)), " is not a numeric variable")
  if (!is.factor(group)) {
    warning(deparse(substitute(group)), " coerced to factor.")
    group <- as.factor(group)
  }
  valid <- stats::complete.cases(y, group)
  centers <- tapply(y[valid], group[valid], center, ...)
  resp <- abs(y - centers[group])
  table <- stats::anova(stats::lm(resp ~ group))[, c(1, 4, 5)]
  rownames(table)[2] <- " "
  attr(table, "heading") <- paste0("Levene's Test for Homogeneity of Variance (center = ",
                                   deparse(substitute(center)), ")")
  table
}

leveneTest.formula <- function(y, data, ...) {
  form <- y
  mf <- if (missing(data)) stats::model.frame(form) else stats::model.frame(form, data)
  if (any(vapply(seq_len(ncol(mf))[-1], function(j) is.numeric(mf[[j]]), NA)))
    stop("Levene's test is not appropriate with quantitative explanatory variables.")
  group <- if (ncol(mf) == 2) mf[, 2] else interaction(mf[, -1, drop = FALSE])
  leveneTest.default(y = mf[, 1], group = group, ...)
}

leveneTest.lm <- function(y, ...) {
  m <- stats::model.frame(y)
  group <- if (ncol(m) == 2) m[, 2] else interaction(m[, -1, drop = FALSE])
  if (any(vapply(seq_len(ncol(m))[-1], function(j) is.numeric(m[[j]]), NA)))
    stop("Levene's test is not appropriate with quantitative explanatory variables.")
  leveneTest.default(y = stats::model.response(m), group = group, ...)
}
