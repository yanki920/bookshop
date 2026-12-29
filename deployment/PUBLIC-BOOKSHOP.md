# Public information for Book Order Manager

The public [homepage](https://tiferes-bookshop.fizzyibis128.chatgpt.site/) and [privacy policy](https://tiferes-bookshop.fizzyibis128.chatgpt.site/privacy/) describe the staff application. The staff workspace remains behind its existing access controls at https://tiferes-shop.netlify.app/. Its OAuth redirect URI and origins are unchanged.

The public build is a static OpenAI Site. Its five assets match `bookshop-public/index.html`, `bookshop-public/privacy/index.html`, `bookshop-public/bookshop.css`, `bookshop-public/mark.svg` and `bookshop-public/shelf.svg`. Copy these files with their relative paths into the existing Site's `dist` directory when updating. `_headers` is for optional static Netlify hosting only. The private shop build does not deploy this directory.

Before publishing an update, review the privacy text against actual data use. After publication, check both links from a signed-out client. Keep Google Auth Platform branding URLs aligned with the public Site. Keep all mailbox connection details and records in the private workspace.
