// The script of another party that reads a page aloud, as such a function works. What it asks for and what it does when
// that fails is in the address of the script. Its own text is in English, and a visitor whose request arrives never sees it.
const asked = new URL(document.currentScript.src).searchParams;
const party = new URL(document.currentScript.src).origin;
const bar = document.createElement("div");
bar.id = "voorlezen";
document.querySelector("main").prepend(bar);
const say = (text) => bar.insertAdjacentHTML("beforeend", `<p class="fout">${text} <a href="#uitleg">[?]</a></p>`);
const failed = () => say("An error has occurred, please try again");
const ready = () => (bar.textContent = "Lees deze pagina voor");
if (asked.has("altijd")) say("Listen to this page with our reader");
// A question that is sent, which loep holds back.
if (asked.has("post")) fetch(`${party}/submit`, { method: "POST", body: "taal=nl" }).then((answer) => (answer.ok ? ready() : failed()), failed);
// A script with the words of the bar: the connection breaks off, or the file is not there for anybody.
for (const [name, path] of [["weg", "/drop"], ["404", "/bestaat-niet.js"]]) {
  if (!asked.has(name)) continue;
  const words = document.createElement("script");
  words.src = `${party}${path}`;
  words.onload = ready;
  words.onerror = failed;
  document.head.append(words);
}
// Only a count of visits: nothing on the page waits for it.
if (asked.has("teller")) fetch(`${party}/submit`, { method: "POST", body: "bezoek=1" }).catch(() => undefined);
// The same question some time after the page loaded, with a word at the place of the answer meanwhile.
if (asked.has("later"))
  setTimeout(() => {
    bar.textContent = "Loading the reader";
    fetch(`${party}/submit`, { method: "POST", body: "taal=nl" }).then(ready, () => (bar.textContent = "The reader is not available"));
  }, 900);
