// "RampUp onboarding" space page: the team lead's view of every new hire's knowledge map.
// UI Kit only (@forge/react components). Data comes from the getDashboard resolver.
import React, { useEffect, useState } from 'react';
import ForgeReconciler, {
  BarChart, Box, DynamicTable, Inline, Lozenge, SectionMessage, Spinner, Stack, Strong, Text, User,
} from '@forge/react';
import { invoke } from '@forge/bridge';

// Same thresholds as masteryLabel() in engine.js.
function masteryAppearance(mastery) {
  if (mastery >= 75) return 'success';
  if (mastery >= 50) return 'information';
  if (mastery >= 30) return 'warning';
  return 'danger';
}

function formatDate(iso) {
  return iso ? new Date(iso).toLocaleDateString() : '-';
}

const App = () => {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);

  useEffect(() => {
    invoke('getDashboard').then(setData).catch((e) => setError(String(e?.message || e)));
  }, []);

  if (error) return <SectionMessage appearance="error" title="Could not load the dashboard"><Text>{error}</Text></SectionMessage>;
  if (!data) return <Spinner label="Loading onboarding results" />;
  if (!data.allowed) {
    return (
      <SectionMessage appearance="warning" title="Team leads only">
        <Text>{data.message}</Text>
      </SectionMessage>
    );
  }
  if (!data.bank) {
    return (
      <SectionMessage appearance="information" title="No onboarding quiz yet">
        <Text>Open Rovo chat, pick the "RampUp Builder" agent and ask it to build a quiz for this space.</Text>
      </SectionMessage>
    );
  }

  const topics = data.topicAverages.map((t) => t.topic);
  const chartData = data.topicAverages
    .filter((t) => t.averageMastery !== null)
    .map((t) => ({ topic: t.topic, mastery: t.averageMastery }));

  const head = {
    cells: [
      { key: 'who', content: 'New hire', isSortable: false },
      ...topics.map((t) => ({ key: t, content: t })),
      { key: 'progress', content: 'Progress' },
      { key: 'started', content: 'Started' },
    ],
  };
  const rows = data.learners.map((l) => ({
    key: l.accountId,
    cells: [
      { key: 'who', content: <User accountId={l.accountId} /> },
      ...topics.map((t) => {
        const m = l.topics[t];
        return {
          key: t,
          content: m ? <Lozenge appearance={masteryAppearance(m.mastery)}>{`${m.mastery}%`}</Lozenge> : <Text>-</Text>,
        };
      }),
      {
        key: 'progress',
        // "Finished · 14 of 30 asked" makes the adaptive saving visible: the quiz stopped early.
        content: (
          <Text>
            {`${l.finished ? 'Finished' : 'In progress'} · ${l.questionsAsked} of ${data.bank.totalQuestions} asked · ${l.correct} correct`}
          </Text>
        ),
      },
      { key: 'started', content: <Text>{formatDate(l.startedAt)}</Text> },
    ],
  }));

  return (
    <Stack space="space.300">
      <Stack space="space.100">
        {/* Confluence already shows the page title ("RampUp onboarding"), so only the summary line here. */}
        <Text>
          {`${data.bank.totalQuestions} questions across ${topics.length} topics · ${data.learners.length} new hire(s) · quiz updated ${formatDate(data.bank.updatedAt)}`}
        </Text>
      </Stack>

      <Inline space="space.100" shouldWrap>
        {data.topicAverages.map((t) => (
          <Box key={t.topic} padding="space.150" backgroundColor="color.background.neutral">
            <Stack space="space.050">
              <Text>{t.topic}</Text>
              <Inline space="space.100">
                {t.averageMastery === null
                  ? <Lozenge appearance="neutral">no answers yet</Lozenge>
                  : <Lozenge appearance={masteryAppearance(t.averageMastery)}>{`team avg ${t.averageMastery}%`}</Lozenge>}
                {t.learnersWithGap > 0 && <Lozenge appearance="warning">{`${t.learnersWithGap} with a gap`}</Lozenge>}
              </Inline>
              <Text>{`${t.questions} questions`}</Text>
            </Stack>
          </Box>
        ))}
      </Inline>

      {chartData.length > 0 && (
        <BarChart
          data={chartData}
          xAccessor="topic"
          yAccessor="mastery"
          title="Team mastery by topic"
          subtitle="Average estimated mastery (%) across new hires"
          height={280}
        />
      )}

      <DynamicTable
        caption="New hires"
        head={head}
        rows={rows}
        emptyView="Nobody has taken the quiz yet. New hires can start it with the RampUp Coach agent in Rovo."
      />

      {/* What the bank has learned about its own questions from the team's answers. */}
      <Stack space="space.100">
        <Text>
          <Strong>What the quiz has learned.</Strong>
          {' Rovo guesses each question\'s difficulty when it writes it. Every answer refines that guess, and the quiz uses the learned difficulty to pick questions and score mastery. A question much harder than labelled may be unclear or have a wrong answer.'}
        </Text>
        <DynamicTable
          caption="Question calibration"
          head={{
            cells: [
              { key: 'question', content: 'Question' },
              { key: 'topic', content: 'Topic' },
              { key: 'labelled', content: 'Rovo\'s label' },
              { key: 'learned', content: 'Learned from answers' },
              { key: 'answers', content: 'Answers' },
            ],
          }}
          rows={(data.calibration || []).map((c) => ({
            key: c.id,
            cells: [
              { key: 'question', content: <Text>{c.question}</Text> },
              { key: 'topic', content: <Text>{c.topic}</Text> },
              { key: 'labelled', content: <Lozenge>{c.labelled}</Lozenge> },
              {
                key: 'learned',
                content: c.learned === null
                  ? <Text>collecting answers</Text>
                  : (
                    <Inline space="space.050">
                      <Lozenge appearance={c.flag ? 'moved' : 'success'}>{c.learned}</Lozenge>
                      {c.flag && <Text>{c.flag}</Text>}
                    </Inline>
                  ),
              },
              { key: 'answers', content: <Text>{`${c.answers} · ${c.percentCorrect}% correct`}</Text> },
            ],
          }))}
          rowsPerPage={10}
          emptyView="No answers yet. The quiz starts learning from the first new hire's answers."
        />
      </Stack>
    </Stack>
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
