.onAttach <- function(libname, pkgname) {
  packageStartupMessage("car (Probest): only vif() and leveneTest() are available in this app.")
}
