
# Class 1

LLM 

Brain in the cloud/server

Instruction --> Context --> Prediction --> Output

# How LLM Works

- Token
- parameter
- Context window --> I-1M O-200k
- temperature --> 0-1
- Hallucination

# Knowledge vs Reasoning

- Search vs LLM

Google vs LLM

# Morden AI Coding Flow

- Developer
- Prompt
- Claude code
- Project Context
- LLM
- Reasoning
- Generated Code

# Promt Engineering Vs Context Engineering

# Claude Context World

- System promt
- Claude.md
- Project Files.
- Folder Structure
- Git History
- Open files
- Previous Conversation
- User promt
- Claude


# Mode Two kind

# plainng mode
# execution mode

# Execution Mode

1. ask before edit
2. Edit automatically
3. Auto mode


# /goal create a todo app list

And goal Mode 2 agent run (Infinity)

1. Main Agent (worker)
2. Secondary Agent (boss) 


# /goal create a todo app list in 10 turn

# Promt Caching (Docs)

Promt caching its least 5 min and max it

# https://platform.claude.com/docs/en/build-with-claude/prompt-caching


# Custom Skills

create a skill which will ensure proper documentation of this project. if the documentation is not present, then it will create one otherwise it will update existing documentation when i run this skill




# Class2.................

# 2.1 Claude.md file global scope persistance memory

# 2.2 Tools Calling

git ls-files | head -100; echo ---; find . -path ./.git -prune -o -path ./node_modules -prune -o -path ./.venv -prune -o -type f -print | grep -v __pycache__ | head -200; echo ---; git log --oneline | head


# cat package.json

# implicit (file dosent know claude)
# explicit (file know)

# Can you create standard claude.md file for this project

Claude.md file when ai give must be read and again and again feedback 


add a dont section and make sure this project never become backend and online database


documentation or docs folder give high level overview of project. or birds of eye view

# 2.3 Multi file Refectoring

work two way

# implicit (file dosent know claude)
# explicit (file know)

# Code Refector 

it is very important suppose my codebase 10 files and each files 6k line so total code 60K code then ai read unneccsary token burn so refector its reduced and below burn token.

# File structure

Suppose my project include a file know i introduced him to follow this code base architecture only and let me know

# /Users/mubin-ostad/work/simple-todo-app Can you please analyze this codebase architecture only and let me know if this structure suits for my current project or not? feel free to suggest your architectural knowledge as well.

This promt has problem beacuse / is custom command so start give .. Now take a message

# ../Users/mubin-ostad/work/simple-todo-app Can you please analyze this codebase architecture only and let me know if this structure suits for my current project or not? feel free to suggest your architectural knowledge as well.

# 2.3 Claude Modes

Basically Two Modes

# plan Modes
# Execute Modes

# /remote-control

/remote-control very fantastics mode.

Which is controlled my phone

need claude mobile app and and link set at phone

২. ফোনের সাথে কানেক্ট করা
ফোন থেকে যুক্ত হওয়ার ২টি সহজ উপায় আছে:

QR Code স্ক্যান করে: ফোনের ক্যামেরা দিয়ে টার্মিনালে দেখানো QR Code স্ক্যান করলে সরাসরি Claude Mobile App-এ সেশনটি ওপেন হবে।

Claude App-এর মাধ্যমে:

ফোনে Claude Mobile App (iOS / Android) ইন্সটল করে পিসির একই Anthropic অ্যাকাউন্টে লগইন করুন।

অ্যাপের ভেতরে Code ট্যাবে গেলে আপনার পিসিতে চলতে থাকা রিমোট সেশনটি দেখতে পাবেন (পাশে সবুজ ডট থাকবে)।

সেশনে ট্যাপ করলেই কানেক্ট হয়ে যাবে।

# 2.4 Custom slash Command

How you make

make .claude file then skill then make docs

# Github skill

# can you create a skill which will write commit msg folllowing conventional commit pattern and push to github.


# 2.5 Permission and Hooks

https://code.claude.com/docs/en/hooks

create a hook on UserPromptSubmit, it will dump the input data into a txt file


# Linux Guru99 Youtube channel video


# 2.6 Project Documentation Build


- https://www.fumadocs.dev/

- https://docusaurus.io/docs/docs-introduction (most popular framework)

How to ready/Create Documentation

- can you please suggest me few documentation frameworks for this project which i can maintain for long term

- https://pypi.org/project/mkdocs-material/

- let's proceed with mkdocs, ask me the questions first and then proceed

# docs techincal, user guide non technical, and api

- Can you please run my mkdocs at localServer also github main where where posible run mkDocs

- Run mkdocs with command

- .venv/bin/mkdocs serve

- http://127.0.0.1:8000/Ai_Agent/


# Class 3

SubAgent

- Own context window
- Own system prompt
- Own tools
- Own permission

# Subagent returns the result of main agents


- Built-in subagents (auto-invoked):
- Explore → fast, read-only. File search / codebase discovery.
- Plan → Plan mode e strategy deyar aage context gather kore.
- General-purpose → explore + modify
- statusline setup (Subagent)

Explore and plan skips claude.md. Other subagents don't skip claude.md

# Custom subagents:

- File location: .claude/agents/ (project) OR ~/.claude/agents/ (global).
- Format: Markdown + YAML frontmatter → name, description, tools, model.
- description is the most important part. it should be action oriented.
e.g.: MUST BE USED for security review
- Subagent's system prompt replaces Claude Code's default prompt completely.
- /agents shows configured agent list.

# StatusLine Documentation

Customise status Line

/statusline show model name and context percentage with a progress bar



# can you please give me some nice sub agent ideas for this project? don't do over engineering..

# SubAgent must be give action like security check and etc etc

build-checker (build-checker.md)

কাজ: npm run build চালিয়ে টাইপ বা নেক্সট-জেএস এরর সামারি দেখায়।

সুবিধা: বড় বিল্ড লগ মূল চ্যাটে আসে না, শুধু ৫-১০ লাইনের রিপোর্ট দেয়।

rules-guard (rules-guard.md)

কাজ: git diff চেক করে CLAUDE.md-এর নিয়ম (Frontend-only, No DB/API routes) মানা হচ্ছে কি না নিশ্চিত করে।

সুবিধা: কোড কমিট করার আগেই আর্কিটেকচারাল ভুল ধরে ফেলে।

theme-checker (theme-checker.md)

কাজ: globals.css স্ক্যান করে ডার্ক ও লাইট থিমের কালার ভ্যারিয়েবল সমান আছে কি না তা চেক করে।

সুবিধা: থিম স্যুইচ করলে কোনো কালার বা ব্যাকগ্রাউন্ড ভেঙে যায় না।

a11y-reviewer (a11y-reviewer.md)

কাজ: aria-label, type="button", কীবোর্ড ফোকাস ও কালার কন্ট্রাস্ট রিড করে।

সুবিধা: ম্যানুয়াল টেস্ট ছাড়া UI অ্যাক্সেসিবিলিটি দ্রুত ভ্যালিডেট করা যায়।

# Can you please create a code review Sub agent? must be used for security review???


# 3.2 Context Management Strategies

- Large Context != Good Output

# /context  command

# /compact

# /compact [instruction] history summary

# if context 90% then compact or not

if logical unit is finished then compact or not

/rewind if roleback then work rewind

rewind not use promt it use from ui

# 3.4 Refector legeacy code.

# Explore
# compact (if needed)
# plan mode
# Safety net
# Incremental
# claude.md

# Promt: please create a refactory strategy and create a task list in md file with checklist. must be modulized.


# /tasks command run which agent create small small task and run


# Class 4

- https://code.claude.com/docs/en/github-actions

# 4.1 Claude code in CI/CD pipeline

CI = continoues integration
CD = continoues Deployment


# claude.md file and file change to review github Action

Use Case:

- auto PR review
- generate changelogs
- enforce code standards

# Promt: please create a github action workflow which prints hello world in the console.


<!--  -->

# https://github.com/TriPSs/conventional-changelog-action 
 can you please create a release workflow which will trigger on main branch push only... and ensure you created release draft and maintain versioning.

<!--  -->



# 4.2 Github Action Integration

- Trigger Claude on: PR opened, push, issue created, test failure

- Store ANTHROPIC_API_KEY in GitHub Secrets → Settings → Secrets

- Use official action: anthropics/claude-code-action@beta


# Github right permission

Settings --> Action --> general --> Allow all actions


# GitHub triggers

pull_request        # PR review
issues.opened       # triage
push                # lint/test
workflow_dispatch   # manual run
schedule            # cron job

# can you please create a pr review workflow which will use claude code to review the pr and it will comment there what it understands. and, also recommend if should i merge it or not.


# 4.3 Github Action

Settings --> Secret and Varriable --> Access Key --> then new repository secret

<!--  -->

is it only taking PR code changes and claude.md file or whole codebase? i don't want it burn so many token

<!--  -->

# 4.4 Auto fixing test

# 4.5 Issue Triage Automation

- Trigger on issues.opened event → puku reads body → applies labels + responds

- puku classifies: bug / feature / question / duplicate

- Can auto-assign priority, request more info, or close stale issues

- GitHub token needed for posting comments + labels via API


# can you please create standard issue template for github while issue then come this template

# 4.6 Test-driven development with Ai

- unit test
- integration test
- e2e test

PlayWright MCP

# https://playwright.dev/

can you please install playwright mcp globally in my pc for puku code

# open google.com in playwright browser and search with Ostad

# can you please browser ostad courses and let me know their popular course

# Search web

android mcp claude

# can you please take screenshot of course purchase flow at ostad and save into this current director


# Class 5

# https://www.npmjs.com/package/openai

# https://platform.claude.com/docs/en/build-with-claude/working-with-messages

# https://platform.claude.com/docs/en/api/messages/create


Here is the text from the input box in the image:


# can you please dump the request response in a separate folder.. put there a txt file, request json and response json file

# Token calculator LLM

ai take all data huge token burn but if i give power which data you must be take then 

# Token Optimization

cahce controll ephimerol and TTL


# Batch API

claude batch api 50 %

if user parallel req and res then batch api.

all is store at req and res

# also ensure proper ai request response logs into another folder. it will log everything


# 4.6 Tools Calling

- Now give power our brainstrom now it is just chatting tools but we give power


# this function is responsible to do
# sum of a and b number and returns p
# input a, b
# return p

function get_weather(a,b) {
  int p = a+b;
  return p;
}


tools=[{
    "name": "get_weather",
    "description": "Get current weather",
    "input_schema": {        # ← NOT "parameters"!
        "type": "object",
        "properties": {"location": {"type": "string"}},
        "required": ["location"]
    }
}]


for two sum

function add_numbers(a,b){
    return a + b;
}

tools=[{
    "name": "add_numbers",
    "description": "Return the sum of two numbers",
    "input_schema": {
        "type": "object",
        "properties": {
            "a": {"type": "number"},
            "b": {"type": "number"}
        },
        "required": ["a", "b"]
    }
}]


# parallel Tools


please implement a tool for this chat ai:
- only 1 function which can search into my
todo list.. it can be rich text search as well..
with pagination support. and make sure this
function is available as a tool in my chatbot


- Suppose Our website 1M json data 

i need only payment related data why sent 1M data to much cost i must use tool calling which search my database only payment then sent it Ai.


# also store search input and output into chat-logs   


# Problem arise at brainstrom tools Calling for weak model
 
While tell toolcalling give me last todo he search all todo beacuse function are not give.


# Which File is better json and yaml

must be yaml file


# this is must be used at tools


# 4.7 Tool Search

first index, last index etc etc

# please figure out all the possible tools for ai in this system and ensure everything.



# now think about this scenario:-

- i have only 10+ tools right now. what if i have 200+ tools?
- which easily possible as my app grows. so, please implement
- tool searching concept properly to ensure you optimize the
- token consume and also make the chat ai more powerful.
- also organize the tools properly so i can manage 200+ tools in
near future.


# Tools Search calling two

1. function we implement
2. already antrophic also implement


# ensure proper console log in the tools like before


# Class 6

# 6.1 Built in server Tools(web Search, Code Execution, Memory,bash)



# 6.2 Custom MCP

Build our custom mcp

# https://github.com/weather-mcp/weather-mcp

# # Claude Code
claude mcp add weather -- npx -y @dangahagan/weather-mcp@latest


# cat /home/nafis-ahamed/.claude.json


puku mcp add weather -- npx -y @dangahagan/weather-mcp@latest


cat /home/nafis-ahamed/.puku-cli.json

just call at weather hooks

what is the current weather in dhaka 

# 6.3 Github mcp server 

please setup at local or project scope github mcp server 

{
  "servers": {
    "github": {
      "type": "http",
      "url": "https://api.githubcopilot.com/mcp/",
      "headers": {
        "Authorization": "Bearer ${input:github_mcp_pat}"
      }
    }
  },
  "inputs": [
    {
      "type": "promptString",
      "id": "github_mcp_pat",
      "description": "GitHub Personal Access Token",
      "password": true
    }
  ]
}


Dont go classic token work at fine tune token

# 6.4 Building Custom MCP server

i want to offer my todo tools/apis through mcp server so anyone can access those privately with a fixed api key.