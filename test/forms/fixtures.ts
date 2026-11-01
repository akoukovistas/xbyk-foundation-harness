// Markup the forms tests share: the POC's ingest/test/forms.test.mjs fixtures (@ e30db6e).

// An ASP.NET WebForms page: one <form> around the site search, a footer sign-up and the cookie banner.
export const WEBFORMS = `<html><body><form method="post" action="/">
  <input type="hidden" name="__VIEWSTATE" value="x">
  <header><div class="search"><input type="text" name="p$lt$ctl01$SmartSearchBox$txtWord" placeholder="Search the site">
    <input type="submit" name="p$lt$ctl01$SmartSearchBox$btnSearch" value="Search"></div></header>
  <main><h1>Welcome</h1></main>
  <div class="signup"><h2>Newsletter</h2><p>Hear about news and events.</p>
    <div id="p_lt_ctl09_NewsletterForm_viewBiz">
      <label for="fn" class="show-for-sr">First Name:</label><input id="fn" type="text" name="p$lt$ctl09$NewsletterForm$viewBiz$FirstName$txtText" placeholder="First Name:">
      <label for="em" class="show-for-sr">Email Address:</label><input id="em" type="text" name="p$lt$ctl09$NewsletterForm$viewBiz$EmailAddress$txtText">
      <div class="g-recaptcha" data-sitekey="k"><textarea name="g-recaptcha-response"></textarea></div>
      <input type="submit" name="p$lt$ctl09$NewsletterForm$viewBiz$btnOK" value="Sign Up">
    </div></div>
  <div id="cookie-consent"><input type="checkbox" name="analytics"><input type="submit" value="Allow cookies"></div>
</form></body></html>`;

export const CONTACT = `<html><body><main><form action="/contact" method="post">
  <fieldset><legend>How should we reply?</legend>
    <label><input type="radio" name="reply" value="email"> Email</label><label><input type="radio" name="reply" value="phone"> Phone</label></fieldset>
  <label for="n">Your name *</label><input id="n" name="name" required>
  <label for="t">Topic</label><select id="t" name="topic"><option value="">Choose</option><option value="bins">Bins</option><option value="roads">Roads</option></select>
  <label for="m">Message</label><textarea id="m" name="message" aria-required="true"></textarea>
  <input type="text" name="hp" style="display:none">
  <button>Send message</button>
</form>
<form action="/login"><label for="u">User</label><input id="u" name="u"><label for="p">Password</label><input id="p" type="password" name="p"><button>Log in</button></form>
<a href="https://acme.typeform.com/to/abc?utm=1">Report a pothole</a>
<a href="https://docs.google.com/document/d/1">Not a form</a>
</main></body></html>`;
