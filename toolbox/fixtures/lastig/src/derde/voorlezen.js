(function () {
  'use strict';
  // The reading service: asks for its texts in the language of the page, and shows its own words when they do not come.
  var base = new URL(document.currentScript.src).origin;
  var box = document.querySelector('[data-voorlezen]');
  var language = document.documentElement.lang;
  fetch(base + '/voorlezen/taal', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ taal: language }) })
    .then(function (answer) { if (!answer.ok) throw new Error(String(answer.status)); return answer.json(); })
    .then(function (texts) {
      box.innerHTML = '<button type="button"></button><p role="status"></p>';
      box.firstChild.textContent = texts.knop;
      box.firstChild.addEventListener('click', function () { box.lastChild.textContent = texts.gestart; });
    })
    .catch(function () { box.innerHTML = '<p>An error has occurred, try again <a href="' + base + '/">[?]</a></p>'; });
})();
