import assert from "node:assert/strict";
import { test } from "node:test";
import { readable } from "@agidawn/backend/content/extract";

const intro = "<p>To reproduce the calculation, use the following complete example with the original training parameters. The calculation uses the same data as the previous experiment.</p>";
const end = "<p>As a result, the trained model converged more quickly without a measurable change in accuracy. A second run reproduced this observation.</p>";
const code = "<pre class='comment-example'><code>function train(model) { return model.run(trainingData); }</code></pre>";
const table = "<table class='comment-example'><tr><th>Dataset</th><th>Training speed</th></tr><tr><td>Initial training without filters</td><td>40</td></tr></table>";
const extract = (html: string) => readable(`<html><body><article>${html}</article></body></html>`, "https://example.org/post")!;

for (const block of [code, table]) {
  test(`an omitted ${block.slice(1, block.indexOf(" "))} between retained paragraphs is partial, without discarding the article`, () => {
    const body = extract(intro + block + end);
    assert.match(body.text, /To reproduce.*second run/s);
    assert.doesNotMatch(body.text, /function train|Training speed/);
    assert.equal(body.quality, "partial");
    assert.deepEqual(body.issues.map(issue => issue.kind), ["truncated-body"]);
    const kept = block.replace("comment-example", "example");
    for (const html of [
      intro + kept + end, intro + block + end + kept, intro + end + block,
      intro + block.replace("class=", "hidden class=") + end,
      intro + block.replace("comment-example", "comment-example sr-only") + end,
      intro + block.replace("comment-example", "promo-code") + end,
      intro + block.replace("class=", 'style="DISPLAY: none !important" class=') + end,
      intro + `<aside>${intro}${block}${end}</aside>` + end,
    ]) assert.equal(extract(html).quality, "ready");
  });
}
