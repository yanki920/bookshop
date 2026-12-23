// These comparisons accept titles already normalized by normalizeLehmannsTitle.
const specifications = new Set(('edition editions volume volumes translation translated english hebrew yiddish german french russian spanish ' +
  'ashkenaz ashkenazi sefard sephardic hardcover hardback softcover softback paperback leather leatherette pocket standard compact ' +
  'regular large small medium travel personal illustrated annotated expanded abridged unabridged revised updated bilingual complete ' +
  'student deluxe original transliterated slipcase slipcased').split(' '));

export function transposedTitle(left,right) {
  const a=left.split(' '), b=right.split(' ');
  if (left===right || left.length!==right.length || left.length<14 || a.length<3 || a.length!==b.length) return false;
  const different=a.filter((word,i)=>word!==b[i]);
  if (different.length!==1 || !a.some((word,i)=>word===b[i] && /^[a-z]{5,}$/.test(word) && !specifications.has(word))) return false;
  const i=a.findIndex((word,k)=>word!==b[k]), from=a[i], to=b[i];
  if (!/^[a-z]{6,}$/.test(from) || !/^[a-z]+$/.test(to) || specifications.has(from) || specifications.has(to)) return false;
  const k=[...from].findIndex((c,j)=>c!==to[j]);
  return k>=0 && from[k]===to[k+1] && from[k+1]===to[k] && from.slice(k+2)===to.slice(k+2);
}

// Shopify lists this English edition as individual volumes. Qualifiers such
// as Large Size, leather or another edition do not match this precise format.
const edition='(?:artscroll )?kleinman (?:ed|edition) midrash rabbah ';
const setPattern=new RegExp('^'+edition+'([a-z]+) ([2-9]) (?:vol|vols|volume|volumes)(?: set)?$');
const partPattern=new RegExp('^'+edition+'([a-z]+) (?:vol|volume) ([1-9]) parshiyos ([a-z]+) through ([a-z]+)$');
export function setSpecification(title) {
  const match=setPattern.exec(title);
  return match && {book:match[1],count:Number(match[2])};
}

export function sameSeriesBook(title,book) {
  return /\bmidrash rabbah\b/.test(title) && title.split(' ').includes(book);
}

export function setGroup(parts,spec,title) {
  const first=parts[0], volumes=new Set(), ranges=new Set();
  const messages=new Set(first.events.map(e=>e.messageId));
  let reason='';
  for (const part of parts) {
    const match=partPattern.exec(part.title);
    if (!match || match[1]!==spec.book || volumes.has(Number(match[2])) || ranges.has(match[3]+' '+match[4]) ||
        part.quantity!==first.quantity || part.reason || part.events.length!==messages.size ||
        part.events.some(e=>!messages.has(e.messageId))) {
      reason='The volumes, edition, quantities or shipment notices differ.';
      break;
    }
    volumes.add(Number(match[2]));
    ranges.add(match[3]+' '+match[4]);
  }
  for (let n=1;n<=spec.count;n++) if (!volumes.has(n)) reason='A complete set is not confirmed in the same notice.';
  if (parts.length!==spec.count) reason='The supplier lines differ from the requested number of volumes.';
  return {...first,title,parts,reason};
}
