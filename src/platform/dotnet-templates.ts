// Reads which Kentico.Xperience.Templates version `dotnet new uninstall` lists. Preflight and step 01 share it, so they
// agree on what is installed. The POC's step 01 only checked that the package name and the version string each
// appeared somewhere in the listing, which any other package's version could satisfy
// (Kentico/xbyk-foundation-poc#10 item 8).

/** The installed template version in `dotnet new uninstall` output, or null when the package is not listed. */
export function installedTemplateVersion(listing: string): string | null {
  const match = /^\s*Kentico\.Xperience\.Templates\s*\r?\n\s*Version:\s*(\S+)/im.exec(listing) ?? /Kentico\.Xperience\.Templates::([\w.-]+)/i.exec(listing);
  return match ? match[1] : null;
}
