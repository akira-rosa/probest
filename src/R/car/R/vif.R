# Variance inflation factors for linear and generalized linear models.
# For a term with one coefficient this is 1 / (1 - R²_j). For terms with several
# coefficients (factors, polynomials) it is the generalized VIF of Fox & Monette (1992),
#   GVIF = det(R11) · det(R22) / det(R),
# where R is the correlation matrix of the coefficient estimates (without the intercept),
# R11 its block for the term and R22 for the other terms; GVIF^(1/(2·Df)) is shown too.
vif <- function(mod, ...) UseMethod("vif")

vif.default <- function(mod, ...) {
  if (any(is.na(stats::coef(mod)))) stop("there are aliased coefficients in the model")
  v <- stats::vcov(mod)
  assign <- attr(stats::model.matrix(mod), "assign")
  if (names(stats::coef(mod))[1] == "(Intercept)") {
    v <- v[-1, -1, drop = FALSE]
    assign <- assign[-1]
  } else warning("No intercept: vifs may not be sensible.")
  terms <- labels(stats::terms(mod))
  n.terms <- length(terms)
  if (n.terms < 2) stop("model contains fewer than 2 terms")
  R <- stats::cov2cor(v)
  detR <- det(R)
  result <- matrix(0, n.terms, 3, dimnames = list(terms, c("GVIF", "Df", "GVIF^(1/(2*Df))")))
  for (term in seq_len(n.terms)) {
    subs <- which(assign == term)
    result[term, 1] <- det(as.matrix(R[subs, subs])) * det(as.matrix(R[-subs, -subs])) / detR
    result[term, 2] <- length(subs)
  }
  if (all(result[, 2] == 1)) result[, 1]
  else {
    result[, 3] <- result[, 1]^(1 / (2 * result[, 2]))
    result
  }
}
