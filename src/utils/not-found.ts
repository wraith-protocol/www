export const NOT_FOUND_TITLE = 'This address is too stealth for us';
export const NOT_FOUND_DESCRIPTION =
  'The page you were looking for left no trace. It may have moved, or the link that brought you here was never real.';

export const NOT_FOUND_HTML = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>Error 404 — Wraith Protocol</title>
  </head>
  <body>
    <main>
      <p>Error 404</p>
      <h1>${NOT_FOUND_TITLE}</h1>
      <p>${NOT_FOUND_DESCRIPTION}</p>
      <a href="/">Back home</a>
    </main>
  </body>
</html>`;
