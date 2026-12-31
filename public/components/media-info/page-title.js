import { pageFacts } from "../../shared/page-facts.js";
import { pageTitle } from "../../domain/media-info.js";
const facts = pageFacts();
facts.listen(["mediaInfo", "chosenFile"], () => { document.title = pageTitle(facts.get("mediaInfo"), facts.get("chosenFile")); });
