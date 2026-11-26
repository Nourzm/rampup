# RampUp privacy policy

_Last updated: November 27, 2026_

RampUp is an Atlassian Forge app made by Nour Zamiche as an independent developer. This policy
explains what data RampUp handles and where it lives.

## Where your data is stored

RampUp runs entirely on Atlassian's Forge platform ("Runs on Atlassian"). It has **no external
servers** and sends no data outside Atlassian. Everything below is kept in Forge app storage,
hosted by Atlassian for your site, and is never shared with the developer or any third party.

## What RampUp stores

| Data | Why |
|---|---|
| Your Atlassian **account ID** | To keep your quiz session and results apart from other people's |
| Your **quiz answers and results** (which questions you answered, whether each was right, your estimated mastery per topic) | To run the adaptive quiz, show your knowledge map, and show the results to the team leads of that space |
| Which questions you have already answered, per question bank | So a retake doesn't count twice when the quiz learns how hard each question is |
| **Question banks** written by RampUp Builder from the space's Confluence pages and Jira issues, including the answers, the source page titles and links | To run the quiz |
| **Aggregated answer statistics** per question (number of answers, number correct, learned difficulty) | So the quiz learns each question's real difficulty |
| The Jira issue keys of learning tasks RampUp created for you | So it doesn't create duplicates |

RampUp reads Confluence pages and Jira issues **as you**, so it only sees content you're allowed
to see. It doesn't store page contents, except the questions written from them.

## Who can see it

- You can see your own knowledge map.
- People who can **edit** the Confluence space (team leads) can see every new hire's results for
  that space on the RampUp onboarding page. RampUp checks this permission with Confluence on
  every request.
- Correct answers are only shown to you after you answer a question.

## Language model processing

The RampUp agents run in Atlassian Rovo. Your chat messages and the content the agents read are
processed by Rovo under Atlassian's own terms and privacy policy. RampUp itself makes no calls to
any other AI service.

## Retention and deletion

- Data stays in Forge storage until the app is uninstalled, a team lead rebuilds the question bank,
  or your Atlassian account is closed.
- RampUp uses Atlassian's personal data reporting API. When Atlassian reports that an account was
  closed or asks for its data to be erased, RampUp deletes that person's session, answers and
  related records.
- When a site uninstalls the app, Atlassian deletes the app's storage for that site.

## Contact

Questions or requests: https://nourzamiche.vercel.app
