import styleCss from "./status-pages.css?inline";
import { escapeHtml } from "./escape-html";
const style = `<style>${styleCss}</style>`;

export const LoadingPage = `
<!doctype html>
<html>
    <head>
      <meta charset="utf-8" />
      ${style}
    </head>
    <body>
        <h1 class="status dots">Loading</h1>
    </body>
</html>
`;

export const NoSiteSelected = `
<!doctype html>
<html>
    <head>
      <meta charset="utf-8" />
      ${style}
    </head>
    <body>
        <h1 class="status">No site selected.</h1>
    </body>
</html>
`;

export const SiteNotFound = (siteName: string, initUrl: string) => `
<!doctype html>
<html>
    <head>
      <meta charset="utf-8" />
      <script src="${escapeHtml(initUrl)}"></script>
      ${style}
    </head>
    <body>
        <h1 class="status">Nothing here…yet.</h1>
        <a class="status-button" href="${escapeHtml(`#/${window.route.composeAddress("edit", window.route.composeQuery(undefined, siteName))}`)}">
            Edit site
        </a>
    </body>
</html>
`;

export const ErrorPage = (e: string) => `
<!doctype html>
<html>
    <head>
      <meta charset="utf-8" />
      ${style}
    </head>
    <body>
        <h1 class="status">Error loading site.</h1>
        <p>${escapeHtml(e)}</p>
    </body>
</html>
`;
