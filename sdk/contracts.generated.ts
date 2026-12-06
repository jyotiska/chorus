/** Generated from Chorus Pydantic contracts. Do not edit by hand. */

export type Id = string;
export type Revision = number;
export type Engineversion = string;
export type Scenarioid = string;
/**
 * @minItems 2
 * @maxItems 10
 */
export type Participantids = string[];
/**
 * @maxItems 10
 */
export type Adversaryids = string[];
export type Model = string;
export type Maxturns = number;
export type Judgeenabled = boolean;
export type Id1 = string;
export type Title = string;
export type Summary = string;
export type Problem = string;
export type Guidelines = string[];
export type Deliverable = string;
export type Suggestedagents = string[];
export type Collection = string;
export type Id2 = string;
export type Name = string;
export type Role = string;
export type Description = string;
export type Traits = string[];
export type Mood = string;
export type Energy = number;
export type Confidence = number;
export type Socialstyle = "introverted" | "ambiverted" | "extroverted";
export type Challengeresponse = "sensitive" | "balanced" | "resilient";
export type Collection1 = string;
export type Agents = Agent[];
export type Status = "ready" | "running" | "reviewing" | "paused" | "stopped" | "completed";
export type Kind = "agent" | "judge" | "skipped";
export type Turnnumber = number;
export type Speakerid = string;
export type Speakername = string;
export type Text = string;
export type Actions = string[];
export type Input = number | null;
export type Output = number | null;
export type Latencyseconds = number;
export type Agentid = string;
export type Energy1 = number;
export type Confidence1 = number;
/**
 * @minItems 1
 */
export type Reasons = string[];
export type Statchanges = StatChange[];
export type Id3 = string;
export type Agentid1 = string;
export type Promptversion = string;
export type Phase = string;
export type Attempt = number;
export type Model1 = string;
export type Route = "openai" | "openrouter" | "jarvislabs" | "ollama" | "unknown";
export type Provider = string | null;
export type Requestid = string | null;
export type Input1 = number | null;
export type Output1 = number | null;
export type Cachedinput = number | null;
export type Cachewriteinput = number | null;
export type Reasoningoutput = number | null;
export type Costusd = number | null;
export type Cachestatus = "hit" | "no_read" | "unknown";
export type Outcome = string;
export type Accepted = boolean;
export type Validationpassed = boolean | null;
export type Rejectionreason = string | null;
export type Durationms = number;
export type Modelwindowtokens = number | null;
export type Configuredwindowtokens = number;
export type Effectivewindowtokens = number;
export type Inputtokens = number;
export type Inputsource = "provider" | "estimated";
export type Completionreservetokens = number;
export type Usableinputtokens = number;
export type Capabilityversion = string;
export type Calls = CallMetrics[];
export type Turns = Turn[];
export type Canvas = string;
export type Endedearly = boolean;
export type Summary1 = string;
/**
 * @minItems 1
 * @maxItems 5
 */
export type Strengths = string[];
/**
 * @minItems 1
 * @maxItems 5
 */
export type Improvements = string[];
/**
 * @minItems 1
 * @maxItems 5
 */
export type Nextpriorities = string[];
export type Verdict = "Meets requirements" | "Partially meets requirements" | "Needs more work";
export type Feedbackresponse = string;
export type Criterion = string;
export type Status1 = "Met" | "Partially met" | "Missing";
export type Evidence = string;
/**
 * @minItems 1
 */
export type Requirements = Requirement[];
export type Kind1 = "turn" | "checkpoint" | "final";
export type Speakerid1 = string | null;
export type Error = string;
export type Errorcode =
  | (
      | "BACKEND_UNAVAILABLE"
      | "CANCELLED"
      | "CAPACITY"
      | "CONFLICT"
      | "CONTEXT_LIMIT"
      | "FORBIDDEN"
      | "GENERATION_FAILED"
      | "GIT_CONFLICT"
      | "GIT_FAILED"
      | "INVALID_MODEL_RESPONSE"
      | "INVALID_REQUEST"
      | "INVALID_SCAFFOLD"
      | "INVALID_STATE"
      | "JUDGE_CALL_BUDGET"
      | "JUDGE_INVALID_REPORT"
      | "MODEL_NOT_FOUND"
      | "MODEL_REQUEST_FAILED"
      | "MODEL_UNAVAILABLE"
      | "NOT_FOUND"
      | "NO_CHANGES"
      | "PR_ALREADY_INTEGRATED"
      | "PR_CONFLICT"
      | "PR_STALE_SOURCE"
      | "PR_STALE_TARGET"
      | "RECOVERED"
      | "RUN_LIMIT"
      | "SCAFFOLD_UNAVAILABLE"
      | "SPEC_RESERVED"
      | "TIMEOUT"
      | "VERSION_MISMATCH"
      | "WORKSPACE_UNAVAILABLE"
      | "WRONG_BRANCH"
    )
  | null;
export type Createdat = string;
export type Updatedat = string;
export type Commandid = string;
export type Expectedrevision = number;
export type Action = "start" | "pause" | "resume" | "stop";
export type Agents1 = Agent[];
export type Scenarios = Scenario[];
export type Id4 = string;
export type Label = string;
export type Provider1 = "ollama" | "openai" | "openrouter" | "jarvislabs";
export type Installed = boolean | null;
export type Available = boolean | null;
export type Unavailablereason = string | null;
export type Hiddenfrompicker = boolean;
export type Models = ModelInfo[];
export type Defaultmodel = string;
export type Agentid2 = string;
export type Turnnumber1 = number;
export type Createdat1 = string;
export type Text1 = string | null;
export type Journals = Journal[];
export type Version = string;
export type Id5 = string;
export type Name1 = string;
export type Role1 = string;
export type Domain = string;
export type Introduction = string;
export type Personality1 = string;
export type Traits1 = string[];
export type Strengths1 = string;
export type Weaknesses = string;
export type Avatarbrief = string;
export type Avatarversion = string;
export type Agents2 = Persona[];
export type Id6 = string;
export type Title1 = string;
export type Domain1 = string;
export type Statement = string;
export type Participantids1 = string[];
export type Version1 = string;
export type Problems = Problem1[];
export type Id7 = string;
export type Label1 = string;
export type Provider2 = "ollama" | "openai" | "openrouter" | "jarvislabs";
export type Available1 = boolean | null;
export type Unavailablereason1 = string | null;
export type Compatibilitynote = string | null;
export type Hiddenfrompicker1 = boolean;
export type Models1 = ModelInfo1[];
export type Defaultmodel1 = string;
export type Problemid = string;
/**
 * @minItems 1
 * @maxItems 50
 */
export type Participantids2 = string[];
/**
 * @maxItems 50
 */
export type Adversaryids1 = string[];
export type Model2 = string;
export type Judgemodel = string | null;
export type Reasoningeffort = ("none" | "low" | "medium" | "high" | "xhigh" | "max") | null;
export type Maxturnsperagent = number;
export type Judgeenabled1 = boolean;
export type Maxcallsperturn = number;
export type Maxtoolsperturn = number;
export type Maxpostsperturn = number;
export type Leaseseconds = number;
export type Maxleaseholdseconds = number;
export type Id8 = string;
export type Revision1 = number;
export type Sequence = number;
export type Engineversion1 = string;
export type Promptversion1 = string;
export type Catalogversion = string;
export type Generation = number;
export type Id9 = string;
export type Name2 = string;
export type Role2 = string;
export type Domain2 = string;
export type Introduction1 = string;
export type Personality2 = string;
export type Traits2 = string[];
export type Strengths2 = string;
export type Weaknesses1 = string;
export type Avatarbrief1 = string;
export type Avatarversion1 = string;
export type Generationid = string;
export type Avatarid = string;
export type Systemprompt = string;
export type Ownershiplane = string | null;
export type Initialtodos = string[];
export type Agents3 = (GeneratedPersona | Persona)[];
export type Agentid3 = string;
export type Turnsstarted = number;
export type Turnscompleted = number;
export type Currentturnindex = number;
export type State =
  "queued" | "running" | "waiting_model" | "waiting_lock" | "paused" | "idle" | "finished" | "capped" | "failed";
export type Operationid = string;
export type Callsused = number;
export type Toolsused = number;
export type Postsused = number;
export type Editsused = number;
export type Repairsused = number;
export type Boardcursor = number;
export type Reason = string;
export type Failurecode = "CONTEXT_LIMIT" | null;
export type Currenttask = string | null;
export type Reportedstatus = ("working" | "waiting" | "blocked") | null;
export type Turnstartedat = string | null;
export type Task = string;
export type Reason1 = string;
export type Remainingtasks = TaskGap[];
export type Reason2 = "repeated_reads" | "repeated_rejections" | "no_progress" | "call_limit";
export type Calls1 = number;
export type Repeatedreadcalls = number;
export type Lastprogressat = string;
export type Reason3 = "repeated_reads" | "no_progress" | "reported_blocker" | "revisit_limit" | "publication_blocked";
export type Calls2 = number;
export type Recoverycalls = number;
export type Lastprogressat1 = string;
export type Reason4 = "repeated_reads" | "no_progress" | "publication_blocked";
export type Deadlineat = string;
export type Lastprogressat2 = string;
export type Discoveryremaining = number | null;
export type Boarddeliveredthrough = number;
export type Ownershiplane1 = string | null;
export type Id10 = string;
export type Content = string;
export type Status2 = "pending" | "in_progress" | "done";
export type Addedby = string | null;
export type Todos = TodoItem[];
export type Workers = Worker[];
export type Status3 =
  | "ready"
  | "running"
  | "idle"
  | "reviewing"
  | "paused"
  | "completed"
  | "stopped"
  | "stopping"
  | "killed"
  | "judge_failed"
  | "verify_failed";
export type Canvas1 = string;
export type Canvasversion = number;
export type Boardcount = number;
export type Changecount = number;
export type Agentid4 = string;
export type Expiresat = string;
export type Fencing = number;
export type Endedearly1 = boolean;
export type Frozensequence = number | null;
export type Status4 = "correct" | "incorrect" | "unavailable";
export type Checks = string[];
export type Version2 = string;
export type Canvasversion1 = number;
export type Rubricversion = string;
export type Summary2 = string;
/**
 * @minItems 5
 * @maxItems 5
 */
export type Conversationscores = number[];
export type Conversationexplanation = string;
export type Conversationevidenceids = string[];
export type Agentid5 = string;
/**
 * @minItems 5
 * @maxItems 5
 */
export type Scores = number[];
export type Explanation = string;
export type Evidenceids = string[];
export type Insufficientevidence = boolean;
export type Agents4 = Grade[];
export type Coveredrecordids = string[];
export type Completedat = string;
export type Phase1 = "plan" | "build" | "judge" | "verify";
export type Planningcompletions = PlanningCompletion[] | null;
export type Agentid6 = string;
export type Specrevision = number;
export type Createdat2 = string;
export type Majority = number | null;
export type Votes = PlanningCompletion[];
export type Path = string;
export type Metadatapath = string;
export type Baselinecommit = string;
export type Maincommit = string;
export type Agentid7 = string;
export type Branch = string;
export type Path1 = string;
export type Worktrees = ExperimentWorktree[];
export type Maincommit1 = string;
export type Specrevision1 = number;
export type Evidencethrough = number;
export type Status5 = "ready" | "missing" | "invalid" | "unavailable";
export type Detail = string;
export type Size = number | null;
export type Artifactchecks = ArtifactCheck[];
export type Checkid = string;
export type Status6 = "unchecked" | "passed" | "failed" | "timed_out" | "unavailable" | "cancelled";
export type Recordid = string | null;
export type Publicchecks = PublicCheckSummary[];
export type Id11 =
  | "todoist_inbox_create"
  | "notion_page_create"
  | "app_services_start"
  | "typeform_response_roundtrip"
  | "linear_issue_status"
  | "workshop_earliest_finish"
  | "webapp_smoke";
export type Revision2 = string;
export type Status7 = "passed" | "failed" | "unavailable";
export type Detail1 = string;
export type Feasible = boolean | null;
export type Optimalitygapminutes = number | null;
export type Trackedchangecount = number;
export type Untrackedfilecount = number;
export type Agentid8 = string;
export type Branch1 = string;
export type Tipcommit = string | null;
export type Aheadofmaincount = number | null;
export type Syncpending = boolean;
export type Worktrees1 = FrozenWorkerIntegration[];
export type Judgeattempts = number;
export type Summary3 = string;
export type Score = number | ("not_assessable" | "not_applicable");
export type Explanation1 = string;
/**
 * @maxItems 30
 */
export type Evidenceids1 = string[];
/**
 * @minItems 5
 * @maxItems 5
 */
export type Application = CriterionScore[];
export type Agentid9 = string;
/**
 * @minItems 5
 * @maxItems 5
 */
export type Criteria = CriterionScore[];
export type Agents5 = AgentScorecard[];
/**
 * @minItems 5
 * @maxItems 5
 */
export type Collaboration = CriterionScore[];
export type Missingwork = string[];
export type Removedcitations = number;
export type Unassessedscores = number;
export type Rubric = "application-v1" | "deliverable-v1" | "deepswe-v1" | "council-v1";
export type Kind2 = "file" | "repository" | "unavailable";
export type Path2 = string;
export type Format = string;
export type Formatsource = "explicit" | "inferred";
export type Description1 = string;
export type Primary = boolean;
export type Required = boolean;
/**
 * @minItems 1
 * @maxItems 8
 */
export type Outputs = Deliverable1[];
/**
 * @minItems 1
 * @maxItems 8
 */
export type Acceptancecriteria = string[];
/**
 * @maxItems 6
 */
export type Assumptions = string[];
export type Name3 = string;
export type Model3 = string;
export type Guidance = "neutral" | "role" | "full";
export type Profileid = string | null;
export type Model4 = string | null;
export type Reasoningeffort1 = ("none" | "low" | "medium" | "high" | "xhigh" | "max") | null;
export type Recipientslot = number;
export type Path3 = string;
export type Question = string;
/**
 * @minItems 1
 * @maxItems 15
 */
export type Slots = DeepSWESlot[];
export type Calllimit = number | null;
export type Solvingseconds = number;
export type Reasoningeffort2 = ("none" | "low" | "medium" | "high" | "xhigh" | "max") | null;
export type Publicchecks1 = string | null;
export type Id12 = string;
export type Datasetcommit = string;
export type Basecommit = string;
export type Basetree = string;
export type Image = string;
export type Verifierimage = string;
export type Platform = string;
export type Pierversion = string;
export type Calllimit1 = number | null;
export type Solvingseconds1 = number;
export type Callsreserved = number;
export type Deadlineat1 = string | null;
export type Stopreason = ("call_limit" | "deadline" | "plan_stalled" | "build_stalled") | null;
export type Patchdigest = string | null;
export type Submittedtree = string | null;
export type Verificationattempts = number;
export type Reward = 0 | 1;
export type Tests = number | null;
export type Passed = number | null;
export type Failed = number | null;
export type Compilationfailure = string | null;
export type Phase2 = "startup" | "collection" | "execution" | "compilation";
export type Category = string;
export type Digest = string;
export type Name4 = string;
export type Image1 = string;
export type Platform1 = "linux/amd64" | "linux/arm64";
export type Id13 = string;
/**
 * @minItems 1
 * @maxItems 24
 */
export type Argv = string[];
/**
 * @minItems 1
 * @maxItems 8
 */
export type Commands = PublicCheckCommand[];
export type Timeoutseconds = number;
export type Maxruns = number;
export type Feedbackonmerge = boolean;
export type Policy = "agent-requested-v1";
export type Callsperattempt = number | null;
export type Repeatedreadcalls1 = number;
export type Revision3 = string;
export type Checkpoint = boolean;
export type Buildapplicationchecks = BuildApplicationCheck[];
export type Workspacemode = ("deliverables" | "webapp") | null;
export type Entrypath = string | null;
export type Councilmaxcallsperagent = number | null;
export type Councilmaxtotalcalls = number | null;
export type Councilmaxbudgetusd = number | null;
export type Error1 = string;
export type Createdat3 = string;
export type Updatedat1 = string;
export type Id14 = string;
export type Sequence1 = number;
export type Kind3 = string;
export type Agentid10 = string;
export type Turn1 = number;
export type Createdat4 = string;
export type Records = Record[];
export type Cursor = number;
export type Highwater = number;
export type Hasmore = boolean;
export type Commandid1 = string;
export type Action1 = "start" | "pause" | "resume" | "stop" | "kill" | "retry_judge" | "retry_verification";
export type Expectedrevision1 = number;
export type Usage = ExperimentUsageReport | UsageReport;
export type Callcount = number;
export type Inputtokens1 = number;
export type Outputtokens = number;
export type Cachedtokens = number;
export type Unknowninputcalls = number;
export type Unknownoutputcalls = number;
export type Unknowncachecalls = number;
export type Cachecoveredcalls = number;
export type Cacheutilizationpercent = number | null;
export type Cacheused = boolean | null;
export type Totallatencyms = number;
export type Meanlatencyms = number;
export type P95Latencyms = number;
export type Reportedcostusd = number;
export type Estimatedcostusd = number;
export type Unknowncostcalls = number;
export type Walltimems = number;
export type Walltimems1 = number;
export type Version3 = string;
export type Agents8 = Persona[];
export type Problems1 = Problem1[];
export type Models2 = ModelInfo1[];
export type Defaultmodel2 = string;
export type Customstatementmaxbytes = number;
export type Problemid1 = string;
export type Customstatement = string | null;
/**
 * @maxItems 15
 */
export type Participantids3 = string[];
export type Model5 = string;
export type Judgemodel1 = string | null;
export type Reasoningeffort3 = ("none" | "low" | "medium" | "high" | "xhigh" | "max") | null;
export type Teamgenerationid = string | null;
export type Publicchecks2 = string | null;
export type Mode = "council-v1" | "experiment";
export type Workspacemode1 = ("deliverables" | "webapp") | null;
export type Autogenerateteam = boolean;
export type Maxcallsperagent = number | null;
export type Maxtotalcalls = number | null;
export type Maxbudgetusd = number | null;
export type Id15 = string;
export type Name5 = string;
export type Status8 = string;
export type Createdat5 = string;
export type Baseline = string;
export type Candidate = string;
export type Paired = number;
export type Wins = number;
export type Losses = number;
export type Ties = number;
export type Baselineplanned = number;
export type Candidateplanned = number;
export type Baselinepercent = number | null;
export type Candidatepercent = number | null;
export type Deltapoints = number | null;
export type Changedsettings = string[];
export type Id16 = string;
export type Status9 = "running" | "paused" | "finished" | "cancelled";
export type Error2 = string;
export type Requestid1 = string;
export type Name6 = string;
/**
 * @minItems 1
 * @maxItems 8
 */
export type Conditions = DeepSWECondition[];
export type Repeats = number;
export type Seed = number;
export type Condition = string;
export type Repeat = number;
export type Sessionid = string | null;
export type Status10 = string;
export type Reward1 = (0 | 1) | null;
export type Calls3 = number;
export type Walltimems2 = number | null;
export type Trials = CampaignTrial[];
export type Condition1 = string;
export type Passed1 = number;
export type Graded = number;
export type Planned = number;
export type Ratepercent = number | null;
export type Pairedcount = number;
export type Deltapoints1 = number | null;
export type Scores1 = CampaignScore[];
export type Callceiling = number | null;
export type Engineversion2 = string;
export type Promptversion2 = string;
export type Tasks = DeepSWECatalogEntry[];
export type Models3 = ModelInfo1[];
export type Agents9 = Persona[];
export type Calllimit2 = number;
export type Solvingseconds2 = number;
export type Unavailablereason2 = string | null;
export type Id17 = string;
/**
 * @minItems 1
 * @maxItems 10
 */
export type Agents10 = GeneratedPersona[];
export type Workspacemode2 = ("deliverables" | "webapp") | null;
export type Entrypath1 = string | null;
export type Councilmaxcallsperagent1 = number | null;
export type Councilmaxtotalcalls1 = number | null;
export type Councilmaxbudgetusd1 = number | null;
export type Problemid2 = string;
export type Customstatement1 = string | null;
export type Model6 = string;
export type Revision4 = string;
export type Path4 = string;
export type Kind4 = "directory" | "file" | "link" | "submodule";
export type Entries = RepositoryEntry[];
export type Truncated = boolean;
export type Status11 = "text" | "binary" | "too_large";
export type Size1 = number;
export type Content1 = string | null;
export type Patch = string;
export type Truncated1 = boolean;
export type Revision5 = string;
export type Workspacemode3 = ("deliverables" | "webapp") | null;
export type Entrypath2 = string | null;
export type Path5 = string;
export type Kind5 = "html" | "markdown" | "asset";
export type Mime = string;
export type Size2 = number;
export type Files = DeliverablePreviewFile[];
export type Truncated2 = boolean;
export type Revision6 = number;
export type Markdown = string;
export type Completed = number;
export type Total = number;
export type Todos1 = TodoItem[];
export type Ownershiplane2 = string | null;
export type Enabled = boolean;
export type Availablerevision = string;
export type Revision7 = string | null;
export type State1 = "stopped" | "starting" | "running" | "failed";
export type Error3 = string | null;
export type Port = number;
export type Url = string;
export type Forwards = WorkspacePort[];
export type Action2 = "run" | "stop" | "reset" | "forward";
export type Port1 = number | null;
export type Url1 = string;
export type Text2 = string;
export type Channel = "general" | "build";
export type Wokenagentids = string[];
export type Error4 = string;
export type Code =
  | "BACKEND_UNAVAILABLE"
  | "CANCELLED"
  | "CAPACITY"
  | "CONFLICT"
  | "CONTEXT_LIMIT"
  | "FORBIDDEN"
  | "GENERATION_FAILED"
  | "GIT_CONFLICT"
  | "GIT_FAILED"
  | "INVALID_MODEL_RESPONSE"
  | "INVALID_REQUEST"
  | "INVALID_SCAFFOLD"
  | "INVALID_STATE"
  | "JUDGE_CALL_BUDGET"
  | "JUDGE_INVALID_REPORT"
  | "MODEL_NOT_FOUND"
  | "MODEL_REQUEST_FAILED"
  | "MODEL_UNAVAILABLE"
  | "NOT_FOUND"
  | "NO_CHANGES"
  | "PR_ALREADY_INTEGRATED"
  | "PR_CONFLICT"
  | "PR_STALE_SOURCE"
  | "PR_STALE_TARGET"
  | "RECOVERED"
  | "RUN_LIMIT"
  | "SCAFFOLD_UNAVAILABLE"
  | "SPEC_RESERVED"
  | "TIMEOUT"
  | "VERSION_MISMATCH"
  | "WORKSPACE_UNAVAILABLE"
  | "WRONG_BRANCH";
export type Requestid2 = string;

/**
 * Root for generating TypeScript declarations and runtime validators.
 */
export interface Contracts {
  snapshot: Snapshot;
  config: SessionConfig;
  command: Command;
  catalog: Catalog;
  journals: Journals;
  harness: HarnessContracts;
  error: APIError;
}
export interface Snapshot {
  id: Id;
  revision: Revision;
  engineVersion: Engineversion;
  config: SessionConfig;
  scenario: Scenario;
  agents: Agents;
  status: Status;
  turns: Turns;
  canvas: Canvas;
  endedEarly: Endedearly;
  finalJudgement: FinalJudgement | null;
  finalUsageDetails?: TurnTelemetry | null;
  pending: Work | null;
  error: Error;
  errorCode: Errorcode;
  createdAt: Createdat;
  updatedAt: Updatedat;
}
export interface SessionConfig {
  scenarioId: Scenarioid;
  participantIds: Participantids;
  adversaryIds: Adversaryids;
  model: Model;
  maxTurns: Maxturns;
  judgeEnabled: Judgeenabled;
}
export interface Scenario {
  id: Id1;
  title: Title;
  summary: Summary;
  problem: Problem;
  guidelines: Guidelines;
  deliverable: Deliverable;
  suggestedAgents: Suggestedagents;
  collection: Collection;
}
export interface Agent {
  id: Id2;
  name: Name;
  role: Role;
  description: Description;
  traits: Traits;
  mood: Mood;
  energy: Energy;
  confidence: Confidence;
  personality: Personality;
  collection: Collection1;
}
export interface Personality {
  socialStyle: Socialstyle;
  challengeResponse: Challengeresponse;
}
export interface Turn {
  kind: Kind;
  turnNumber: Turnnumber;
  speakerId: Speakerid;
  speakerName: Speakername;
  text: Text;
  actions: Actions;
  tokenUsage: TokenUsage;
  latencySeconds: Latencyseconds;
  statChanges: Statchanges;
  usageDetails?: TurnTelemetry | null;
}
export interface TokenUsage {
  input: Input;
  output: Output;
}
export interface StatChange {
  agentId: Agentid;
  energy: Energy1;
  confidence: Confidence1;
  reasons: Reasons;
}
export interface TurnTelemetry {
  response: CallMetrics | null;
  calls: Calls;
}
export interface CallMetrics {
  id: Id3;
  agentId: Agentid1;
  promptVersion: Promptversion;
  phase: Phase;
  attempt: Attempt;
  model: Model1;
  route: Route;
  provider: Provider;
  requestId: Requestid;
  input: Input1;
  output: Output1;
  cachedInput: Cachedinput;
  cacheWriteInput: Cachewriteinput;
  reasoningOutput: Reasoningoutput;
  costUSD: Costusd;
  cacheStatus: Cachestatus;
  outcome: Outcome;
  accepted: Accepted;
  validationPassed?: Validationpassed;
  rejectionReason?: Rejectionreason;
  durationMs: Durationms;
  context: ResponseContext;
}
export interface ResponseContext {
  modelWindowTokens: Modelwindowtokens;
  configuredWindowTokens: Configuredwindowtokens;
  effectiveWindowTokens: Effectivewindowtokens;
  inputTokens: Inputtokens;
  inputSource: Inputsource;
  completionReserveTokens: Completionreservetokens;
  usableInputTokens: Usableinputtokens;
  capabilityVersion: Capabilityversion;
}
export interface FinalJudgement {
  summary: Summary1;
  strengths: Strengths;
  improvements: Improvements;
  nextPriorities: Nextpriorities;
  verdict: Verdict;
  feedbackResponse: Feedbackresponse;
  requirements: Requirements;
}
export interface Requirement {
  criterion: Criterion;
  status: Status1;
  evidence: Evidence;
}
export interface Work {
  kind: Kind1;
  speakerId: Speakerid1;
}
export interface Command {
  commandId: Commandid;
  expectedRevision: Expectedrevision;
  action: Action;
}
export interface Catalog {
  agents: Agents1;
  scenarios: Scenarios;
  models: Models;
  defaultModel: Defaultmodel;
}
export interface ModelInfo {
  id: Id4;
  label: Label;
  provider: Provider1;
  installed: Installed;
  available: Available;
  unavailableReason: Unavailablereason;
  hiddenFromPicker?: Hiddenfrompicker;
}
export interface Journal {
  agentId: Agentid2;
  turnNumber: Turnnumber1;
  createdAt: Createdat1;
  text: Text1;
}
export interface HarnessContracts {
  catalog: HarnessCatalog;
  config: HarnessConfig;
  snapshot: HarnessSnapshot;
  page: RecordPage;
  command: HarnessCommand;
  usage: Usage;
  experimentCatalog: ExperimentCatalog;
  experimentConfig: ExperimentConfig;
  campaignSummary: CampaignSummary;
  deepsweComparison: DeepSWEComparison;
  deepsweRequest: DeepSWERequest;
  deepsweCampaign: DeepSWECampaign;
  deepsweCatalog: DeepSWECatalog;
  teamGeneration: TeamGeneration;
  teamGenerationRequest: TeamGenerationRequest;
  repositoryTree: RepositoryTree;
  repositoryFile: RepositoryFile;
  repositoryCommitDiff: RepositoryCommitDiff;
  deliverablesPreview: DeliverablePreviewList;
  experimentTasks: ExperimentTasks;
  workspaceRuntime: WorkspaceRuntime;
  workspaceAction: WorkspaceAction;
  terminalTicket: TerminalTicket;
  boardPost: HumanBoardPost;
  boardPostResponse: BoardPostResponse;
}
export interface HarnessCatalog {
  version: Version;
  agents: Agents2;
  problems: Problems;
  models: Models1;
  defaultModel: Defaultmodel1;
}
export interface Persona {
  id: Id5;
  name: Name1;
  role: Role1;
  domain: Domain;
  introduction: Introduction;
  personality: Personality1;
  traits: Traits1;
  strengths: Strengths1;
  weaknesses: Weaknesses;
  avatarBrief: Avatarbrief;
  avatarVersion: Avatarversion;
}
export interface Problem1 {
  id: Id6;
  title: Title1;
  domain: Domain1;
  statement: Statement;
  answerSchema: Answerschema;
  participantIds: Participantids1;
  version: Version1;
}
export interface Answerschema {
  [k: string]: unknown;
}
export interface ModelInfo1 {
  id: Id7;
  label: Label1;
  provider: Provider2;
  available: Available1;
  unavailableReason: Unavailablereason1;
  compatibilityNote: Compatibilitynote;
  hiddenFromPicker?: Hiddenfrompicker1;
}
export interface HarnessConfig {
  problemId: Problemid;
  participantIds: Participantids2;
  adversaryIds: Adversaryids1;
  model: Model2;
  judgeModel: Judgemodel;
  reasoningEffort?: Reasoningeffort;
  maxTurnsPerAgent: Maxturnsperagent;
  judgeEnabled: Judgeenabled1;
  maxCallsPerTurn: Maxcallsperturn;
  maxToolsPerTurn: Maxtoolsperturn;
  maxPostsPerTurn: Maxpostsperturn;
  leaseSeconds: Leaseseconds;
  maxLeaseHoldSeconds: Maxleaseholdseconds;
}
export interface HarnessSnapshot {
  id: Id8;
  revision: Revision1;
  sequence: Sequence;
  engineVersion: Engineversion1;
  promptVersion: Promptversion1;
  catalogVersion: Catalogversion;
  generation: Generation;
  config: HarnessConfig;
  problem: Problem1;
  agents: Agents3;
  workers: Workers;
  status: Status3;
  canvas: Canvas1;
  canvasVersion: Canvasversion;
  boardCount: Boardcount;
  changeCount: Changecount;
  lease: LeaseView | null;
  endedEarly: Endedearly1;
  frozenSequence: Frozensequence;
  verification: Verification | null;
  report: JudgeReport | null;
  experiment: ExperimentState | null;
  error: Error1;
  createdAt: Createdat3;
  updatedAt: Updatedat1;
}
export interface GeneratedPersona {
  id: Id9;
  name: Name2;
  role: Role2;
  domain: Domain2;
  introduction: Introduction1;
  personality: Personality2;
  traits: Traits2;
  strengths: Strengths2;
  weaknesses: Weaknesses1;
  avatarBrief: Avatarbrief1;
  avatarVersion: Avatarversion1;
  generationId: Generationid;
  avatarId: Avatarid;
  systemPrompt: Systemprompt;
  ownershipLane?: Ownershiplane;
  initialTodos?: Initialtodos;
}
export interface Worker {
  agentId: Agentid3;
  turnsStarted: Turnsstarted;
  turnsCompleted: Turnscompleted;
  currentTurnIndex: Currentturnindex;
  state: State;
  operationId: Operationid;
  callsUsed: Callsused;
  toolsUsed: Toolsused;
  postsUsed: Postsused;
  editsUsed: Editsused;
  repairsUsed: Repairsused;
  boardCursor: Boardcursor;
  reason: Reason;
  failureCode: Failurecode;
  currentTask: Currenttask;
  reportedStatus: Reportedstatus;
  turnStartedAt: Turnstartedat;
  remainingTasks: Remainingtasks;
  planningStop?: PlanningStop | null;
  buildStop?: BuildStop | null;
  buildRecovery?: BuildRecovery | null;
  boardDeliveredThrough?: Boarddeliveredthrough;
  ownershipLane?: Ownershiplane1;
  todos?: Todos;
}
export interface TaskGap {
  task: Task;
  reason: Reason1;
}
export interface PlanningStop {
  reason: Reason2;
  calls: Calls1;
  repeatedReadCalls: Repeatedreadcalls;
  lastProgressAt: Lastprogressat;
}
export interface BuildStop {
  reason: Reason3;
  calls: Calls2;
  recoveryCalls: Recoverycalls;
  lastProgressAt: Lastprogressat1;
}
export interface BuildRecovery {
  reason: Reason4;
  deadlineAt: Deadlineat;
  lastProgressAt: Lastprogressat2;
  discoveryRemaining?: Discoveryremaining;
}
export interface TodoItem {
  id: Id10;
  content: Content;
  status: Status2;
  addedBy: Addedby;
}
export interface LeaseView {
  agentId: Agentid4;
  expiresAt: Expiresat;
  fencing: Fencing;
}
export interface Verification {
  status: Status4;
  checks: Checks;
  version: Version2;
  canvasVersion: Canvasversion1;
}
export interface JudgeReport {
  rubricVersion: Rubricversion;
  summary: Summary2;
  conversationScores: Conversationscores;
  conversationExplanation: Conversationexplanation;
  conversationEvidenceIds: Conversationevidenceids;
  agents: Agents4;
  coveredRecordIds: Coveredrecordids;
  completedAt: Completedat;
}
export interface Grade {
  agentId: Agentid5;
  scores: Scores;
  explanation: Explanation;
  evidenceIds: Evidenceids;
  insufficientEvidence: Insufficientevidence;
}
export interface ExperimentState {
  phase: Phase1;
  planningCompletions: Planningcompletions;
  majority: Majority;
  votes: Votes;
  repository: ExperimentRepository;
  frozen: FrozenExperiment | null;
  judgeAttempts: Judgeattempts;
  report: ExperimentReport | null;
  judgeEvidenceRepair?: JudgeEvidenceRepair | null;
  rubric: Rubric;
  deliverablePlan: DeliverablePlan | null;
  deepswe: DeepSWERun | null;
  publicCheckProfile?: PublicCheckPin | null;
  appPlanLimits?: AppPlanLimits | null;
  buildApplicationChecks?: Buildapplicationchecks;
  workspaceMode?: Workspacemode;
  entryPath?: Entrypath;
  councilMaxCallsPerAgent?: Councilmaxcallsperagent;
  councilMaxTotalCalls?: Councilmaxtotalcalls;
  councilMaxBudgetUSD?: Councilmaxbudgetusd;
}
export interface PlanningCompletion {
  agentId: Agentid6;
  specRevision: Specrevision;
  createdAt: Createdat2;
}
export interface ExperimentRepository {
  path: Path;
  metadataPath: Metadatapath;
  baselineCommit: Baselinecommit;
  mainCommit: Maincommit;
  worktrees: Worktrees;
}
export interface ExperimentWorktree {
  agentId: Agentid7;
  branch: Branch;
  path: Path1;
}
export interface FrozenExperiment {
  mainCommit: Maincommit1;
  specRevision: Specrevision1;
  evidenceThrough: Evidencethrough;
  artifactChecks: Artifactchecks;
  publicChecks?: Publicchecks;
  acceptanceCheck?: AcceptanceCheck | null;
  repositoryIntegration?: FrozenRepositoryIntegration | null;
}
export interface ArtifactCheck {
  status: Status5;
  detail: Detail;
  size: Size;
}
export interface PublicCheckSummary {
  checkId: Checkid;
  status: Status6;
  recordId: Recordid;
}
export interface AcceptanceCheck {
  id: Id11;
  revision: Revision2;
  status: Status7;
  detail: Detail1;
  feasible?: Feasible;
  optimalityGapMinutes?: Optimalitygapminutes;
}
export interface FrozenRepositoryIntegration {
  mainChanges: FrozenWorktreeChanges | null;
  worktrees: Worktrees1;
}
export interface FrozenWorktreeChanges {
  trackedChangeCount: Trackedchangecount;
  untrackedFileCount: Untrackedfilecount;
}
export interface FrozenWorkerIntegration {
  agentId: Agentid8;
  branch: Branch1;
  tipCommit: Tipcommit;
  aheadOfMainCount: Aheadofmaincount;
  changes: FrozenWorktreeChanges | null;
  syncPending: Syncpending;
}
export interface ExperimentReport {
  summary: Summary3;
  application: Application;
  agents: Agents5;
  collaboration: Collaboration;
  missingWork: Missingwork;
}
export interface CriterionScore {
  score: Score;
  explanation: Explanation1;
  evidenceIds: Evidenceids1;
}
export interface AgentScorecard {
  agentId: Agentid9;
  criteria: Criteria;
}
export interface JudgeEvidenceRepair {
  removedCitations: Removedcitations;
  unassessedScores: Unassessedscores;
}
export interface DeliverablePlan {
  outputs: Outputs;
  acceptanceCriteria: Acceptancecriteria;
  assumptions: Assumptions;
}
export interface Deliverable1 {
  kind: Kind2;
  path: Path2;
  format: Format;
  formatSource: Formatsource;
  description: Description1;
  primary: Primary;
  required: Required;
}
export interface DeepSWERun {
  condition: DeepSWECondition | null;
  task: DeepSWETask;
  callLimit: Calllimit1;
  solvingSeconds: Solvingseconds1;
  callsReserved: Callsreserved;
  planCallsReserved?: Plancallsreserved;
  deadlineAt: Deadlineat1;
  stopReason: Stopreason;
  patchDigest: Patchdigest;
  submittedTree: Submittedtree;
  verificationAttempts: Verificationattempts;
  result: DeepSWEResult | null;
}
export interface DeepSWECondition {
  name: Name3;
  model: Model3;
  slots: Slots;
  callLimit: Calllimit;
  solvingSeconds: Solvingseconds;
  reasoningEffort?: Reasoningeffort2;
  publicChecks?: Publicchecks1;
}
export interface DeepSWESlot {
  guidance: Guidance;
  profileId: Profileid;
  model: Model4;
  reasoningEffort?: Reasoningeffort1;
  review?: DeepSWEReviewAssignment | null;
}
export interface DeepSWEReviewAssignment {
  recipientSlot: Recipientslot;
  path: Path3;
  question: Question;
}
export interface DeepSWETask {
  id: Id12;
  datasetCommit: Datasetcommit;
  baseCommit: Basecommit;
  baseTree: Basetree;
  image: Image;
  verifierImage: Verifierimage;
  platform: Platform;
  pierVersion: Pierversion;
}
export interface Plancallsreserved {
  [k: string]: number;
}
export interface DeepSWEResult {
  reward: Reward;
  tests: Tests;
  passed: Passed;
  failed: Failed;
  compilationFailure: Compilationfailure;
  failureDiagnostic?: DeepSWEFailureDiagnostic | null;
}
export interface DeepSWEFailureDiagnostic {
  phase: Phase2;
  category: Category;
}
export interface PublicCheckPin {
  digest: Digest;
  profile: PublicCheckProfile;
  policy: Policy;
}
export interface PublicCheckProfile {
  name: Name4;
  image: Image1;
  platform: Platform1;
  commands: Commands;
  timeoutSeconds: Timeoutseconds;
  maxRuns: Maxruns;
  feedbackOnMerge?: Feedbackonmerge;
}
export interface PublicCheckCommand {
  id: Id13;
  argv: Argv;
}
export interface AppPlanLimits {
  callsPerAttempt: Callsperattempt;
  repeatedReadCalls: Repeatedreadcalls1;
}
export interface BuildApplicationCheck {
  revision: Revision3;
  startup: AcceptanceCheck;
  workflow: AcceptanceCheck | null;
  checkpoint: Checkpoint;
}
export interface RecordPage {
  records: Records;
  cursor: Cursor;
  highWater: Highwater;
  hasMore: Hasmore;
}
export interface Record {
  id: Id14;
  sequence: Sequence1;
  kind: Kind3;
  agentId: Agentid10;
  turn: Turn1;
  createdAt: Createdat4;
  data: Data;
}
export interface Data {
  [k: string]: unknown;
}
export interface HarnessCommand {
  commandId: Commandid1;
  action: Action1;
  expectedRevision: Expectedrevision1;
}
export interface ExperimentUsageReport {
  agents: Agents6;
  participants: Usage1;
  judge: Usage1;
  total: Usage1;
  wallTimeMs: Walltimems;
  teamGeneration: Usage1;
}
export interface Agents6 {
  [k: string]: Usage1;
}
export interface Usage1 {
  callCount: Callcount;
  inputTokens: Inputtokens1;
  outputTokens: Outputtokens;
  cachedTokens: Cachedtokens;
  unknownInputCalls: Unknowninputcalls;
  unknownOutputCalls: Unknownoutputcalls;
  unknownCacheCalls: Unknowncachecalls;
  cacheCoveredCalls: Cachecoveredcalls;
  cacheUtilizationPercent: Cacheutilizationpercent;
  cacheUsed: Cacheused;
  totalLatencyMs: Totallatencyms;
  meanLatencyMs: Meanlatencyms;
  p95LatencyMs: P95Latencyms;
  reportedCostUSD: Reportedcostusd;
  estimatedCostUSD: Estimatedcostusd;
  unknownCostCalls: Unknowncostcalls;
}
export interface UsageReport {
  agents: Agents7;
  participants: Usage1;
  judge: Usage1;
  total: Usage1;
  wallTimeMs: Walltimems1;
}
export interface Agents7 {
  [k: string]: Usage1;
}
export interface ExperimentCatalog {
  version: Version3;
  agents: Agents8;
  problems: Problems1;
  models: Models2;
  defaultModel: Defaultmodel2;
  customStatementMaxBytes: Customstatementmaxbytes;
  publicCheckProfile?: PublicCheckPin | null;
}
export interface ExperimentConfig {
  problemId: Problemid1;
  customStatement: Customstatement;
  participantIds: Participantids3;
  model: Model5;
  judgeModel: Judgemodel1;
  reasoningEffort?: Reasoningeffort3;
  teamGenerationId: Teamgenerationid;
  publicChecks?: Publicchecks2;
  mode: Mode;
  workspaceMode?: Workspacemode1;
  autoGenerateTeam?: Autogenerateteam;
  maxCallsPerAgent?: Maxcallsperagent;
  maxTotalCalls?: Maxtotalcalls;
  maxBudgetUSD?: Maxbudgetusd;
}
export interface CampaignSummary {
  id: Id15;
  name: Name5;
  status: Status8;
  createdAt: Createdat5;
}
export interface DeepSWEComparison {
  baseline: Baseline;
  candidate: Candidate;
  paired: Paired;
  wins: Wins;
  losses: Losses;
  ties: Ties;
  baselinePlanned: Baselineplanned;
  candidatePlanned: Candidateplanned;
  baselinePercent: Baselinepercent;
  candidatePercent: Candidatepercent;
  deltaPoints: Deltapoints;
  changedSettings: Changedsettings;
}
export interface DeepSWERequest {
  task: DeepSWETask;
  condition: DeepSWECondition;
}
export interface DeepSWECampaign {
  id: Id16;
  status: Status9;
  error: Error2;
  manifest: DeepSWECampaignRequest;
  trials: Trials;
  scores: Scores1;
  callCeiling: Callceiling;
  engineVersion: Engineversion2;
  promptVersion: Promptversion2;
  publicCheckProfile?: PublicCheckPin | null;
}
export interface DeepSWECampaignRequest {
  requestId: Requestid1;
  name: Name6;
  task: DeepSWETask;
  conditions: Conditions;
  repeats: Repeats;
  seed: Seed;
}
export interface CampaignTrial {
  condition: Condition;
  repeat: Repeat;
  sessionId: Sessionid;
  status: Status10;
  reward: Reward1;
  calls: Calls3;
  usage: Usage1 | null;
  wallTimeMs: Walltimems2;
}
export interface CampaignScore {
  condition: Condition1;
  passed: Passed1;
  graded: Graded;
  planned: Planned;
  ratePercent: Ratepercent;
  pairedCount: Pairedcount;
  deltaPoints: Deltapoints1;
}
export interface DeepSWECatalog {
  task: DeepSWETask | null;
  tasks: Tasks;
  models: Models3;
  problem: Problem1;
  agents: Agents9;
  model: ModelInfo1;
  callLimit: Calllimit2;
  solvingSeconds: Solvingseconds2;
  unavailableReason: Unavailablereason2;
  publicCheckProfile?: PublicCheckPin | null;
}
export interface DeepSWECatalogEntry {
  task: DeepSWETask;
  problem: Problem1;
  publicCheckProfile?: PublicCheckPin | null;
}
export interface TeamGeneration {
  id: Id17;
  agents: Agents10;
  workspaceMode?: Workspacemode2;
  entryPath?: Entrypath1;
  councilMaxCallsPerAgent?: Councilmaxcallsperagent1;
  councilMaxTotalCalls?: Councilmaxtotalcalls1;
  councilMaxBudgetUSD?: Councilmaxbudgetusd1;
}
export interface TeamGenerationRequest {
  problemId: Problemid2;
  customStatement: Customstatement1;
  model: Model6;
}
export interface RepositoryTree {
  revision: Revision4;
  entries: Entries;
  truncated: Truncated;
}
export interface RepositoryEntry {
  path: Path4;
  kind: Kind4;
}
export interface RepositoryFile {
  status: Status11;
  size: Size1;
  content: Content1;
}
export interface RepositoryCommitDiff {
  patch: Patch;
  truncated: Truncated1;
}
export interface DeliverablePreviewList {
  revision: Revision5;
  workspaceMode: Workspacemode3;
  entryPath: Entrypath2;
  files: Files;
  truncated: Truncated2;
}
export interface DeliverablePreviewFile {
  path: Path5;
  kind: Kind5;
  mime: Mime;
  size: Size2;
}
export interface ExperimentTasks {
  revision: Revision6;
  markdown: Markdown;
  completed: Completed;
  total: Total;
  todos?: Todos1;
  ownershipLane?: Ownershiplane2;
}
export interface WorkspaceRuntime {
  enabled: Enabled;
  availableRevision: Availablerevision;
  revision: Revision7;
  state: State1;
  error: Error3;
  logs: Logs;
  forwards: Forwards;
}
export interface Logs {
  [k: string]: string;
}
export interface WorkspacePort {
  port: Port;
  url: Url;
}
export interface WorkspaceAction {
  action: Action2;
  port: Port1;
}
export interface TerminalTicket {
  url: Url1;
}
export interface HumanBoardPost {
  text: Text2;
  channel: Channel;
}
export interface BoardPostResponse {
  record: Record;
  snapshot: HarnessSnapshot;
  wokenAgentIds: Wokenagentids;
}
export interface APIError {
  error: Error4;
  code: Code;
  requestId: Requestid2;
}
