import { randomUUID } from "node:crypto";
import { app, launchSmokeBrowser, newSmokePage } from "./smoke-browser.mjs";

const suffix = randomUUID().slice(0, 8);
const title = `Chorus synthetic form ${suffix}`;
const question = `Chorus synthetic question ${suffix}`;
const answer = `Chorus synthetic answer ${suffix}`;
const owner = `chorus-smoke-${suffix}`;
const options = {
  sameOriginNavigation: true,
  executablePath: "/opt/chorus/smoke-chromium",
  args: ["--disable-gpu", "--num-raster-threads=1", "--renderer-process-limit=2"],
};
const titleName = /^(?:form (?:title|name)(?:\b.*)?|title|untitled form)$/i;
const questionName = /^(?:question(?:\s+(?:1|prompt|title|text|label))?|what would you like to (?:know|ask)\??)$/i;
const ownerName = /^owner (?:id|identity)(?:\b.*)?$/i;
const newFormName = /^(?:\+\s*)?(?:new|create|add) (?:a )?form(?:\s*[→↗])?$/i;
const createAndPublishName = /^create (?:and|&) publish(?: form)?(?:\s*[→↗])?$/i;
const publishName = /^publish(?: form)?(?:\s*[→↗])?$/i;
const previewName = /^(?:(?:preview|open|view) (?:public )?form|public form)(?:\s*[→↗])?$/i;
const submitName = /^(?:send response|submit(?: response| answer)?)(?:\s*[→↗])?$/i;
const reviewName = /^(?:view responses|review responses|responses|results)(?:\s*[→↗])?$/i;
let stage = "start the isolated browser";
let status = "unavailable";
let creationStatus;
let publicationStatus;
let submissionStatus;
let reviewStatus;
let publicLoadFailure;
let browser;

const action = (page, name) => page.getByRole("button", { name })
  .or(page.getByRole("link", { name })).filter({ visible: true }).first();
const field = (page, name) => page.getByRole("textbox", { name })
  .or(page.getByPlaceholder(name)).filter({ visible: true }).first();
const apiResponse = (page, method, matches) => page.waitForResponse((response) => {
  const request = response.request();
  return request.method() === method && matches(request);
}, { timeout: 5000 }).catch(() => null);
const observePublication = (page) => apiResponse(page, "POST",
  (request) => /\/publish\/?$/.test(new URL(request.url()).pathname));
const clickAndObserve = async (control, observation) => {
  const [response] = await Promise.all([observation, control.click()]);
  return response;
};

try {
  const opened = await launchSmokeBrowser(options);
  browser = opened.browser;
  const creator = opened.page;
  status = "failed";
  stage = "load the form builder";
  const home = await creator.goto(app, { waitUntil: "domcontentloaded", timeout: 5000 });
  if (!home?.ok()) throw new Error("Form builder did not load");

  status = "unavailable";
  stage = "identify the form title and question controls";
  const formTitle = field(creator, titleName);
  const formQuestion = field(creator, questionName);
  const newForm = action(creator, newFormName);
  await formTitle.or(newForm).first().waitFor();
  if (!await formTitle.isVisible()) await newForm.click();
  await Promise.all([formTitle.waitFor(), formQuestion.waitFor()]);
  const createAndPublish = creator.getByRole("button", { name: createAndPublishName }).filter({ visible: true }).first();
  const createDraft = creator.getByRole("button", { name: newFormName }).filter({ visible: true }).first();
  const create = createDraft.or(createAndPublish).first();
  await create.waitFor();
  const combined = await createAndPublish.isVisible();

  status = "failed";
  stage = "create a form with one short-text question";
  const ownerField = field(creator, ownerName);
  if (await ownerField.isVisible()) await ownerField.fill(owner);
  await formTitle.fill(title);
  await formQuestion.fill(question);
  const combinedPublication = combined ? observePublication(creator) : null;
  const creation = await clickAndObserve(combined ? createAndPublish : createDraft,
    apiResponse(creator, "POST", (request) => request.postData()?.includes(title)));
  creationStatus = creation?.status();
  if (creation && !creation.ok()) throw new Error("Form creation rejected");

  let publication;
  if (combined) {
    stage = "publish the form";
    publication = await combinedPublication;
  } else {
    status = "unavailable";
    stage = "identify the Publish form control";
    const publish = action(creator, publishName);
    await publish.waitFor();
    status = "failed";
    stage = "publish the form";
    publication = await clickAndObserve(publish, observePublication(creator));
  }
  status = "failed";
  publicationStatus = publication?.status();
  if (publication && !publication.ok()) throw new Error("Form publication rejected");

  status = "unavailable";
  stage = "identify the local public form link";
  const preview = creator.getByRole("link", { name: previewName }).filter({ visible: true }).first();
  const shareField = creator.getByRole("textbox", { name: /^(?:published form link|public form link|share link)$/i })
    .and(creator.locator("input[readonly], textarea[readonly]")).filter({ visible: true }).first();
  await preview.or(shareField).first().waitFor();
  const previewHref = await preview.isVisible() ? await preview.getAttribute("href") : await shareField.inputValue();
  const previewUrl = previewHref && new URL(previewHref, creator.url());
  if (!previewUrl || previewUrl.origin !== app) throw new Error("Public form is not local");

  // A combined builder may hold the current form only in its open document.
  const creatorContext = creator.context();
  const creatorUrl = creator.url();
  status = "unavailable";
  stage = "prepare a separate respondent browser session";
  if (!combined) await creator.close();
  const respondent = await newSmokePage(browser, options);
  status = "failed";
  stage = "open the published form as a separate respondent";
  respondent.on("response", (response) => {
    if (response.status() >= 400 && response.request().method() === "GET"
        && ["document", "fetch", "xhr"].includes(response.request().resourceType())) publicLoadFailure = response.status();
  });
  const openedForm = await respondent.goto(previewUrl.href, { waitUntil: "domcontentloaded", timeout: 5000 });
  if (!openedForm?.ok()) throw new Error("Published form could not load");
  await respondent.getByRole("heading", { name: title, exact: true }).filter({ visible: true }).first().waitFor({ timeout: 6500 });
  publicLoadFailure = undefined;

  status = "unavailable";
  stage = "identify the answer and Send response controls";
  const responseField = field(respondent, new RegExp(`^(?:${question}\\b.*|(?:type|enter|write) your answer.*|(?:your )?answer)$`, "i"));
  const submit = respondent.getByRole("button", { name: submitName }).filter({ visible: true }).first();
  await Promise.all([responseField.waitFor(), submit.waitFor()]);

  status = "failed";
  stage = "submit a response to the published form";
  await responseField.fill(answer);
  const submission = await clickAndObserve(submit, apiResponse(respondent, "POST",
    (request) => request.postData()?.includes(answer)));
  submissionStatus = submission?.status();
  if (submission && !submission.ok()) throw new Error("Response submission rejected");

  status = "unavailable";
  stage = "reopen the creator browser session";
  await respondent.context().close();
  let reviewPage = creator;
  if (!combined) {
    reviewPage = await creatorContext.newPage();
    status = "failed";
    stage = "return to the published form as its creator";
    const ownerPage = await reviewPage.goto(creatorUrl, { waitUntil: "domcontentloaded", timeout: 5000 });
    if (!ownerPage?.ok()) throw new Error("Creator form could not load");
  }

  status = "unavailable";
  stage = "identify the creator’s response review control";
  const review = action(reviewPage, reviewName);
  await review.waitFor();
  const reviewHref = await review.getAttribute("href");
  if (reviewHref && new URL(reviewHref, reviewPage.url()).origin !== app) throw new Error("Response review is not local");

  status = "failed";
  stage = "read the exact submitted answer in the creator’s responses";
  reviewPage.on("response", (response) => {
    if (!response.ok() && response.status() >= 400) {
      const request = response.request();
      if (request.method() === "GET" && /\/responses\/?$/.test(new URL(request.url()).pathname)) reviewStatus = response.status();
    }
  });
  await review.click();
  const visibleAnswer = reviewPage.getByText(answer, { exact: true }).filter({ visible: true }).first();
  const reviewError = reviewPage.getByRole("heading", { name: /responses (?:couldn.t be loaded|unavailable)|form (?:was )?not found/i })
    .filter({ visible: true }).first();
  await visibleAnswer.or(reviewError).first().waitFor();
  if (!await visibleAnswer.isVisible()) throw new Error("Creator could not read the response");

  console.log(JSON.stringify({ status: "passed", detail: "Created and published a form, submitted a response as a separate respondent, and found the exact answer in the creator’s responses." }));
} catch {
  const creation = creationStatus >= 400 ? ` Form creation HTTP ${creationStatus}.` : "";
  const publication = publicationStatus >= 400 ? ` Form publication HTTP ${publicationStatus}.` : "";
  const load = publicLoadFailure === undefined ? "" : ` Public form load HTTP ${publicLoadFailure}.`;
  const submission = submissionStatus === undefined ? "" : ` Response submission HTTP ${submissionStatus}.`;
  const review = reviewStatus === undefined ? "" : ` Creator response lookup HTTP ${reviewStatus}.`;
  console.log(JSON.stringify({ status, detail: `Could not ${stage}.${creation}${publication}${load}${submission}${review}` }));
} finally {
  await browser?.close();
}
