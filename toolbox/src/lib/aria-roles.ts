/** The roles of WAI-ARIA 1.3 that an author can use, with "image" and "none" next to "img" and "presentation", and two that loep prints for elements without an ARIA role. */
const ARIA_ROLES = new Set(
  (
    "alert alertdialog application article banner blockquote button caption cell checkbox code columnheader combobox comment complementary contentinfo definition deletion dialog directory document emphasis feed figure form " +
    "generic grid gridcell group heading image img insertion link list listbox listitem log main mark marquee math menu menubar menuitem menuitemcheckbox menuitemradio meter navigation none note option paragraph presentation " +
    "progressbar radio radiogroup region row rowgroup rowheader scrollbar search searchbox sectionfooter sectionheader separator slider spinbutton status strong subscript suggestion superscript switch tab table tablist tabpanel " +
    "term textbox time timer toolbar tooltip tree treegrid treeitem iframe"
  ).split(" "),
);

export const isAriaRole = (name: string): boolean => {
  const role = name.trim().toLowerCase();
  return ARIA_ROLES.has(role) || /^(?:doc|graphics)-[a-z]+$/.test(role);
};
