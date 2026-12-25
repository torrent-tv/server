/** Return chapter entries in source-timeline order, excluding invalid positions. */
export function navigableSections(sections) {
  return (Array.isArray(sections) ? sections : [])
    .filter((section) => typeof section?.id === "string" && Number.isFinite(section.startSeconds) && section.startSeconds >= 0)
    .sort((left, right) => left.startSeconds - right.startSeconds || (left.order ?? 0) - (right.order ?? 0));
}

/** Build a tree only from parent identifiers declared by the media source. */
export function chapterTree(sections) {
  const nodes = navigableSections(sections).map((section) => ({ section, children: [] }));
  const byId = new Map(nodes.map((node) => [node.section.id, node]));
  const roots = [];

  for (const node of nodes) {
    const parent = byId.get(node.section.parentId);
    if (parent && parent !== node) parent.children.push(node);
    else roots.push(node);
  }

  return roots;
}

/** Return timeline intervals clipped to the known media duration. */
export function playbackSectionIntervals(sections, duration) {
  if (!Number.isFinite(duration) || duration <= 0) return [];
  const ordered = navigableSections(sections).filter((section) => section.startSeconds < duration);
  const byId = new Map(ordered.map((section) => [section.id, section]));
  // The next entry under the same parent, for each entry: one walk from the end.
  const nextSiblings = new Array(ordered.length);
  const later = new Map();
  for (let index = ordered.length - 1; index >= 0; index -= 1) {
    nextSiblings[index] = later.get(ordered[index].parentId);
    later.set(ordered[index].parentId, ordered[index]);
  }

  return ordered.flatMap((section, index) => {
    const startSeconds = section.startSeconds;
    if (section.endSeconds !== null && section.endSeconds !== undefined &&
      (!Number.isFinite(section.endSeconds) || section.endSeconds <= startSeconds)) return [];
    const parent = byId.get(section.parentId);
    const nextSibling = nextSiblings[index];
    const explicitEnd = Number.isFinite(section.endSeconds) && section.endSeconds > startSeconds
      ? section.endSeconds
      : null;
    const displayEnd = Number.isFinite(section.displayEndSeconds) && section.displayEndSeconds > startSeconds
      ? section.displayEndSeconds
      : null;
    const siblingEnd = Number.isFinite(nextSibling?.startSeconds) ? nextSibling.startSeconds : null;
    const parentEnd = Number.isFinite(parent?.endSeconds) && parent.endSeconds > startSeconds
      ? parent.endSeconds
      : Number.isFinite(parent?.displayEndSeconds) && parent.displayEndSeconds > startSeconds
        ? parent.displayEndSeconds
        : null;
    const endSeconds = Math.min(
      duration,
      explicitEnd ?? displayEnd ?? siblingEnd ?? duration,
      siblingEnd ?? duration,
      parentEnd ?? duration
    );
    return endSeconds > startSeconds ? [{ ...section, startSeconds, endSeconds }] : [];
  });
}

/**
 * How deep each section stands: the steps from its `parentId` upward through
 * `byId` until the id is not there, was already met, or is the section's own.
 * Every id is followed once; its chain ends outside the list or on a cycle.
 *
 * @param {Map<string, { parentId?: string | null }>} byId
 * @returns {(section: { id: string, parentId?: string | null }) => number}
 */
function chapterDepths(byId) {
  /** id -> `length`: distinct ids from it upward; `ring`, `at`: the cycle its chain ends on and where it enters. */
  const chains = new Map();
  /** Ids outside a cycle, each after its parent. */
  const branches = [];
  const ringMembers = [];
  for (const start of byId.keys()) {
    const path = [];
    const onPath = new Map();
    let id = start;
    while (byId.has(id) && !chains.has(id) && !onPath.has(id)) {
      onPath.set(id, path.length);
      path.push(id);
      id = byId.get(id).parentId;
    }
    if (onPath.has(id)) {
      const members = path.splice(onPath.get(id));
      const ring = { size: members.length };
      members.forEach((member, at) => {
        chains.set(member, { length: members.length, ring, at, inRing: true, size: 1 });
        ringMembers.push(member);
      });
    }
    for (let index = path.length - 1; index >= 0; index -= 1) {
      const above = chains.get(byId.get(path[index]).parentId);
      chains.set(path[index], { length: (above?.length ?? 0) + 1, ring: above?.ring, at: above?.at, inRing: false, size: 1 });
      branches.push(path[index]);
    }
  }
  // Number every branch so that the ids below one id form one interval: whether one stands on the chain of another
  // is then one comparison.
  for (let index = branches.length - 1; index >= 0; index -= 1) {
    const above = chains.get(byId.get(branches[index]).parentId);
    if (above) above.size += chains.get(branches[index]).size;
  }
  let free = 0;
  const place = (chain, above) => {
    chain.from = above ? above.next : free;
    if (above) above.next += chain.size;
    else free += chain.size;
    chain.next = chain.from + 1;
  };
  for (const member of ringMembers) place(chains.get(member));
  for (const id of branches) place(chains.get(id), chains.get(byId.get(id).parentId));

  return ({ id, parentId }) => {
    const above = chains.get(parentId);
    if (!above) return 0;
    const own = chains.get(id);
    if (own.inRing) {
      if (own.ring !== above.ring) return above.length;
      const { size } = own.ring;
      return above.length - size + ((own.at - above.at + size) % size);
    }
    // A repeated id whose sections name different parents can stand on the chain of this section's parent; the
    // steps then end there.
    const onChain = own.from <= above.from && above.from < own.from + own.size;
    return onChain ? above.length - own.length : above.length;
  };
}

/** Return the section covering the viewer's current position, or null in a gap. */
export function currentSectionId(sections, currentTime, duration) {
  if (!Number.isFinite(currentTime) || currentTime < 0) return null;
  const byId = new Map(navigableSections(sections).map((section) => [section.id, section]));
  const depthOf = chapterDepths(byId);

  let active = null;
  let activeDepth = -1;
  for (const section of playbackSectionIntervals(sections, duration)) {
    if (section.startSeconds > currentTime || currentTime >= section.endSeconds) continue;
    const depth = depthOf(section);
    if (depth > activeDepth || (depth === activeDepth && section.startSeconds > active?.startSeconds)) {
      active = section;
      activeDepth = depth;
    }
  }
  return active?.id ?? null;
}

/** Return the localized display title used by the chapter list and timeline. */
export function sectionTitle(section) {
  const title = section?.titles?.find((entry) => typeof entry?.text === "string" && entry.text.trim());
  return title?.text.trim() || "Untitled chapter";
}

/** Return a readable chapter label that does not rely on segment color. */
export function sectionLabel(section) {
  const title = sectionTitle(section);
  const type = sectionTypeLabel(section?.type);
  return type === "Chapter" ? title : `${type}: ${title}`;
}

/** Return the chapter type as readable text. */
export function sectionTypeLabel(type) {
  return ({ opening: "Opening", ending: "Ending", credits: "Credits", "post-credits": "Post-credits" })[type] ?? "Chapter";
}

/** Format a media timestamp as m:ss or h:mm:ss. */
export function formatChapterTime(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return "–:––";
  const total = Math.floor(seconds);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const remainder = total % 60;
  return hours > 0
    ? `${hours}:${String(minutes).padStart(2, "0")}:${String(remainder).padStart(2, "0")}`
    : `${minutes}:${String(remainder).padStart(2, "0")}`;
}
