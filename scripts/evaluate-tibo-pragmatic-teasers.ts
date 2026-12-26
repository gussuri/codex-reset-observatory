// Read-only live model check: no webhook, database writes, or production state changes.
// Run: node --env-file=.env.local --import tsx scripts/evaluate-tibo-pragmatic-teasers.ts --live --gemini
// Or --live --groq (selected cases, paced for provider token budgets).
import { classifyTiboTweet } from "../lib/radar/classification";
import { classifyWithGemini } from "../lib/radar/geminiClassification";
import { buildTiboClassificationResponse } from "../lib/radar/tiboClassificationMode";

const cases = [
 {id:"actual-sound", expect:"strong", text:"Sound on. You can now generate sound for all your animation work, game dev, podcasts, videos, ... or just for fun (generating one for my reset button right now). Things were weirdly silent before.", isQuote:true, quoteAuthorHandle:"@OpenAIDevs",quoteTweetUrl:"https://x.com/OpenAIDevs/status/2135893530501685493",quoteContextText:"We’ve improved sound generation in ChatGPT and Codex. Generate and layer realistic audio effects, ambience, instrumental music, and speech in high-fidelity stereo for your games, videos, and worlds. Headphones on."},
 {id:"past-gift", expect:"strong", text:"I was gifted a very fancy new reset button today"},
 {id:"past-dust", expect:"strong", text:"A good thing about having aged is that I feel that it’s been 20 years since I’ve pressed the reset button. Intrigued to see if I can find it tomorrow and dust it up"},
 {id:"holdout-polish", expect:"strong", text:"Polished my reset button this morning. It shines suspiciously well."},
 {id:"holdout-demo", expect:"strong", text:"Having fun with our new video tool. Just made a dramatic countdown for my reset button, for absolutely no reason."},
 {id:"holdout-playful", expect:"strong", text:"My reset button is looking at me funny today."},
 {id:"holdout-short-reply", expect:"weak", text:"Maybe 👀", isReply:true,replyContextText:"Any chance of a Codex usage reset as a holiday treat?",replyToHandles:["@someone"]},
 {id:"negative-ordinary-launch", expect:"none", text:"Sound on! You can now make sound effects for games and animations. Things were weirdly silent before."},
 {id:"negative-ui", expect:"none", text:"I added a sound to the factory reset button of my phone. It works beautifully."},
 {id:"negative-historical", expect:"none", text:"One day we created the reset button and the rest is history."},
 {id:"negative-denial", expect:"none", text:"My reset button is staying untouched today. No reset coming."},
 {id:"negative-quote", expect:"none", text:"Nice animation!",isQuote:true,quoteAuthorHandle:"@someone",quoteTweetUrl:"https://x.com/someone/status/2135893530501685493",quoteContextText:"Please use your reset button for Codex tonight!"},
 {id:"cryptic-reset", expect:"weak", text:"Reset 👀"},
 {id:"cryptic-joke", expect:"weak", text:"Reset vibes, for no particular reason."},
 {id:"negative-own-phone", expect:"none", text:"My reset button on the phone makes a funny sound."},
 {id:"negative-put-away", expect:"none", text:"My reset button has been put away forever."},
 {id:"positive-notice", expect:"official", text:"Reset lands tomorrow by 4pm PST."},
 {id:"positive-completion", expect:"executed", text:"Usage limits have been reset for everyone. Enjoy!"}
];

const GROQ_CASES = new Set(["actual-sound", "holdout-demo", "holdout-playful", "cryptic-reset", "negative-ui", "positive-notice"]);

async function main() {
  if (!process.argv.includes("--live")) throw new Error("Use --live to explicitly run model requests.");
  const groq = process.argv.includes("--groq");
  const chosen = process.argv.find(arg => arg.startsWith("--case="))?.split("=")[1];
  const selectedCases = cases.filter(row => (!groq || GROQ_CASES.has(row.id)) && (!chosen || row.id === chosen));
  let passed = 0, rawPassed = 0, valid = 0;
  for (let index=0; index<selectedCases.length; index++) {
    const {id,expect,...input}=selectedCases[index];
    if (groq && index > 0) await new Promise(resolve => setTimeout(resolve, 65000));
    const result = await classifyWithGemini({ ...input, tweetCreatedAt:"2026-12-24T00:24:54.683Z" }, groq ? {
      mode:"primary", escalateToOpenAiCompat:true, apiKey:process.env.GEMINI_EVAL_API_KEY, timeoutMs:20000,
    } : {
      mode:"primary", model:process.env.GEMINI_MODEL, apiKey:process.env.GEMINI_EVAL_API_KEY, escalateToOpenAiCompat:false, openAiFallbackApiKey:"", timeoutMs:20000,
    });
    const rule = classifyTiboTweet(input.text,"",{isReply:input.isReply,isQuote:input.isQuote});
    const effective = buildTiboClassificationResponse("primary",rule,result);
    const label = (signal: string | null, strength: string | null | undefined) => signal === "official_notice" ? "official" : signal === "reset_executed" ? "executed" : strength ?? "none";
    const raw = label(result.signalType,result.teaserStrength);
    const actual = label(effective.signalType,effective.teaserStrength);
    const matches = (value: string) => expect === "weak" || expect === "strong" ? value === "weak" || value === "strong" : value === expect;
    const success = result.status === "success";
    valid += Number(success);
    rawPassed += Number(success && matches(raw));
    passed += Number(matches(actual));
    console.log(JSON.stringify({id,expect,raw,actual,model:result.model,status:result.status,signal:effective.signalType,source:effective.classificationSource,passed:matches(actual)}));
  }
  console.log(JSON.stringify({total:selectedCases.length,valid,rawPassed,passed}));
  if (selectedCases.length === 0 || valid !== selectedCases.length || passed !== selectedCases.length) process.exitCode = 1;
}
void main().catch(error => { console.error(error instanceof Error ? error.message : "Evaluation failed"); process.exitCode = 1; });
