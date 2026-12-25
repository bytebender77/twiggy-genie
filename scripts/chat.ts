// Talk to Genie from the terminal: npm run chat -- '{"diet":"veg","city":"Pune"}' 'kadai paneer' 'make it two' 'yes'
import { runTurn } from '../lib/agent/genie';
import { callLlm } from '../lib/agent/llm';
import { connectPglite, setupSchema } from '../lib/db';
import { createGuest, evalProfileSchema } from '../lib/core/users';
const db = await connectPglite(); await setupSchema(db);
const [profile, ...texts] = process.argv.slice(2);
const user = await createGuest(db, evalProfileSchema.parse(JSON.parse(profile!)));
for (const t of texts) {
  console.log('\nUSER:', t);
  for await (const e of runTurn(db, user, t, process.env.LLM_API_KEY ? callLlm : null)) {
    if (e.type === 'tool_end') console.log('  tool', e.step.tool, JSON.stringify(e.step.args), '=>', e.step.summary);
    if (e.type === 'done') console.log('GENIE:', e.reply, '\n  ', JSON.stringify(e.stats));
  }
}
process.exit(0);
