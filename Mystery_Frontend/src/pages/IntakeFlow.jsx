import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { generateAIProcess, saveProcess, updateProcess } from '../lib/apiService';
import { layoutAiDiagram } from '../lib/aiDiagramLayout';
import { DiagramPreview } from './AiPanel';
import ProcessStepList from '../components/model/ProcessStepList';
import { validateBpmn } from '../lib/intake/validateBpmn';
import { compileBpmn } from '../lib/intake/compileBpmn';
import IntakeScreens from './IntakeScreens';
import { applyIntakeToRawDiagram } from '../lib/intake/applyIntake';
import ConfirmationCard from './ConfirmationCard';
import { useAuth } from '@/context/AuthContext';
import { useLanguage } from '@/context/LanguageContext';
import { detectLanguageWithConfidence, getSuggestionBanner, t } from '../lib/intake/i18n';
import {
  friendlyError,
  ensureDefaultBranchProbabilities,
  findHiddenStructuralIssues,
} from '../lib/intake/friendlyErrors';
import { normalizeAndRepairBpmn, undoRepairChange } from '../lib/intake/deterministicNormalizer';
import { stripTrailingPunctuation } from '../lib/intake/stepListHelper';
import {
  Sparkles,
  Wand2,
  CheckCircle,
  AlertCircle,
  Loader2,
  MessageSquare,
  RotateCcw,
  ArrowRight,
  ArrowLeft,
  HelpCircle,
  Check,
  Trash2,
  Play,
  Users,
  Clock,
  Flame,
  Building,
  Target,
  Sliders,
  Edit3,
  Info,
} from 'lucide-react';

const EXAMPLE_DESCRIPTIONS = [
  {
    label: 'Coffee Shop',
    text: 'Customer orders and pays at counter, barista prepares espresso drink, customer picks up drink at collection window.',
  },
  {
    label: 'Clinic Visit',
    text: 'Patient checks in with receptionist, nurse measures vital signs, doctor examines patient, patient collects prescription at front desk.',
  },
  {
    label: 'Order Delivery',
    text: 'Customer places online order, warehouse staff packs the parcel, courier delivers order to customer address.',
  },
];

/**
 * IntakeFlow: Guided mode for non-technical business owners.
 *
 * Step 1:
 *  - Large prompt textarea ("Describe what happens from the moment a customer arrives until they leave")
 *  - "Show me my process" button calling generateAIProcess
 *  - Reuses DiagramPreview
 *  - Clarification response handled in a friendly chat bubble
 *  - "Is this right?" with Confirm and "Fix it" (Fix it switches to Chat mode with diagram context)
 *  - Confirm stores rawDiagram in intake state and advances to next step
 *  - Loading, error, and empty states included
 */
export default function IntakeFlow({
  state,
  updateState,
  onStartOver,
  onSwitchToChat,
  onApplyDiagram,
  onConfirmApply,
  onSaveAndSimulate,
  isExpanded = false,
}) {
  const navigate = useNavigate();
  const [isSimulatingNav, setIsSimulatingNav] = useState(false);
  const auth = useAuth();
  const user = auth?.user;
  const [localStep, setLocalStep] = useState(1);
  const [localDescription, setLocalDescription] = useState('');
  const [localRawDiagram, setLocalRawDiagram] = useState(null);
  const [localVersion, setLocalVersion] = useState(1);
  const [localKeptSteps, setLocalKeptSteps] = useState([]);
  const [localAnswers, setLocalAnswers] = useState(null);
  const [localValidation, setLocalValidation] = useState({ errors: [], repairs: [] });

  const step = state?.currentStep !== undefined ? state.currentStep : localStep;
  const description = state?.flowText !== undefined ? state.flowText : localDescription;
  const rawDiagram = state?.rawDiagram !== undefined ? state.rawDiagram : localRawDiagram;
  const version = state?.version !== undefined ? state.version : localVersion;
  const keptSteps = state?.keptSteps !== undefined ? state.keptSteps : localKeptSteps;
  const intakeAnswers = state?.answers !== undefined ? state.answers : localAnswers;
  const validationErrors = state?.validationResult?.errors || localValidation?.errors || [];
  const assumptions = state?.validationResult?.repairs || localValidation?.repairs || [];
  const { preferredLanguage, setLanguage } = useLanguage();
  const [suggestedLanguage, setSuggestedLanguage] = useState(null);
  const intakeLanguage = preferredLanguage;

  const updateGuided = useCallback((patchOrFn) => {
    if (updateState) {
      updateState(patchOrFn);
    } else {
      if (typeof patchOrFn === 'function') {
        const patch = patchOrFn({
          currentStep: localStep,
          flowText: localDescription,
          rawDiagram: localRawDiagram,
          version: localVersion,
          keptSteps: localKeptSteps,
          answers: localAnswers,
          validationResult: localValidation,
        });
        if (patch.currentStep !== undefined) setLocalStep(patch.currentStep);
        if (patch.flowText !== undefined) setLocalDescription(patch.flowText);
        if (patch.rawDiagram !== undefined) setLocalRawDiagram(patch.rawDiagram);
        if (patch.version !== undefined) setLocalVersion(patch.version);
        if (patch.keptSteps !== undefined) setLocalKeptSteps(patch.keptSteps);
        if (patch.answers !== undefined) setLocalAnswers(patch.answers);
        if (patch.validationResult !== undefined) setLocalValidation(patch.validationResult);
      } else {
        if (patchOrFn.currentStep !== undefined) setLocalStep(patchOrFn.currentStep);
        if (patchOrFn.flowText !== undefined) setLocalDescription(patchOrFn.flowText);
        if (patchOrFn.rawDiagram !== undefined) setLocalRawDiagram(patchOrFn.rawDiagram);
        if (patchOrFn.version !== undefined) setLocalVersion(patchOrFn.version);
        if (patchOrFn.keptSteps !== undefined) setLocalKeptSteps(patchOrFn.keptSteps);
        if (patchOrFn.answers !== undefined) setLocalAnswers(patchOrFn.answers);
        if (patchOrFn.validationResult !== undefined) setLocalValidation(patchOrFn.validationResult);
      }
    }
  }, [updateState, localStep, localDescription, localRawDiagram, localVersion, localKeptSteps, localAnswers, localValidation]);

  const [branchProbs, setBranchProbs] = useState({});
  const [editedBranches, setEditedBranches] = useState(new Set());
  const [autoBalance, setAutoBalance] = useState(true);

  // Auto-prefill any exclusive split gateways without probabilities with 50/50 (or equal share) estimated defaults
  useEffect(() => {
    if (!rawDiagram || !Array.isArray(rawDiagram.nodes) || !Array.isArray(rawDiagram.edges)) return;
    const patched = ensureDefaultBranchProbabilities(rawDiagram);
    if (patched !== rawDiagram) {
      const val = validateBpmn(patched);
      updateGuided((prev) => {
        if (prev?.rawDiagram === patched) return prev;
        return {
          ...prev,
          rawDiagram: patched,
          validationResult: val,
        };
      });
    }
  }, [rawDiagram, updateGuided]);

  const activeDecisionGateway = useMemo(() => {
    if (!rawDiagram?.nodes) return null;
    const gw = rawDiagram.nodes.find((n) => {
      const isGw = n.type?.includes('gateway');
      if (!isGw) return false;
      const outEdges = (rawDiagram.edges || []).filter((e) => e.source === n.id);
      return outEdges.length >= 2;
    });
    if (gw) {
      const outEdges = (rawDiagram.edges || []).filter((e) => e.source === gw.id);
      return {
        gatewayId: gw.id,
        label: gw.data?.label || gw.label || gw.id,
        branches: outEdges.map((e, idx) => ({
          edgeId: e.id,
          target: e.target,
          label: e.label || e.data?.label || `Option ${idx + 1}`,
          probability: e.data?.probability != null ? e.data.probability : e.probability,
          isEstimated: e.data?.probabilityEstimated ?? e.probabilityEstimated ?? true,
        })),
      };
    }
    return null;
  }, [rawDiagram]);

  const unresolvedGateway = useMemo(() => {
    if (state?.validationResult?.unresolvedGateways?.length > 0) {
      return state.validationResult.unresolvedGateways[0];
    }
    if (rawDiagram?.unresolvedGateways?.length > 0) {
      return rawDiagram.unresolvedGateways[0];
    }
    return activeDecisionGateway;
  }, [state?.validationResult, rawDiagram, activeDecisionGateway]);

  const currentBranchProbs = useMemo(() => {
    if (!activeDecisionGateway) return [];
    return activeDecisionGateway.branches.map((b, idx) => {
      if (branchProbs[idx] !== undefined) {
        return branchProbs[idx];
      }
      if (b.probability != null && !isNaN(Number(b.probability))) {
        return Math.round(Number(b.probability) * 100);
      }
      return Math.round(100 / activeDecisionGateway.branches.length);
    });
  }, [activeDecisionGateway, branchProbs]);

  const probSum = useMemo(() => {
    if (!currentBranchProbs || currentBranchProbs.length === 0) return 100;
    return currentBranchProbs.reduce((acc, v) => acc + (typeof v === 'number' ? v : 0), 0);
  }, [currentBranchProbs]);

  const hasInvalidBranchProb = useMemo(() => {
    if (!activeDecisionGateway) return false;
    return currentBranchProbs.some(
      (v) => v === '' || typeof v !== 'number' || isNaN(v) || v < 0 || v > 100
    );
  }, [activeDecisionGateway, currentBranchProbs]);

  const probSumError = useMemo(() => {
    if (!activeDecisionGateway) return null;
    const stepLabel = activeDecisionGateway.label || 'Decision';
    const cleanStep = stripTrailingPunctuation(stepLabel);
    if (hasInvalidBranchProb) {
      return intakeLanguage === 'ur-roman'
        ? `'${cleanStep}' par har branch ka percentage 0 se 100 ke darmiyan hona chahiye`
        : `Each branch percentage at '${cleanStep}' must be between 0 and 100`;
    }
    if (probSum !== 100) {
      return intakeLanguage === 'ur-roman'
        ? `'${cleanStep}' par split ka total ${probSum}%, 100 hona zaroori hai`
        : `The split at '${cleanStep}' totals ${probSum}% instead of 100%`;
    }
    return null;
  }, [activeDecisionGateway, hasInvalidBranchProb, probSum, intakeLanguage]);

  const hiddenStructuralIssues = useMemo(() => {
    if (!rawDiagram) return [];
    return findHiddenStructuralIssues(rawDiagram);
  }, [rawDiagram]);

  const isConfirmBlocked = useMemo(() => {
    // Structural problems are self-healed by the auto-repair engine.
    // Confirm is only blocked if the user explicitly created an invalid probability sum.
    return Boolean(probSumError);
  }, [probSumError]);

  const confirmBlockedReason = useMemo(() => {
    if (probSumError) {
      return probSumError;
    }
    return null;
  }, [probSumError]);

  const confirmButtonLabel = useMemo(() => {
    if (!isConfirmBlocked) {
      return t('confirm', intakeLanguage);
    }
    if (probSumError) {
      return `Confirm (${probSumError})`;
    }
    return t('confirm', intakeLanguage);
  }, [isConfirmBlocked, probSumError, intakeLanguage]);

  const [isWhatChangedOpen, setIsWhatChangedOpen] = useState(true);

  const handleUndoChange = useCallback(
    (changeId) => {
      if (!rawDiagram) return;
      const deep = JSON.parse(JSON.stringify(rawDiagram));
      const restored = undoRepairChange(deep, changeId);
      const validation = validateBpmn(restored, { allowUnresolved: true });
      updateGuided((prev) => ({
        ...prev,
        rawDiagram: restored,
        version: (prev.version || 1) + 1,
        validationResult: validation,
      }));
    },
    [rawDiagram, updateGuided]
  );

  const unresolvedStep = useMemo(() => {
    if (!rawDiagram?.nodes || !Array.isArray(rawDiagram.nodes)) return null;
    const flowNodes = rawDiagram.nodes.filter(
      (n) => n.type !== 'pool' && n.type !== 'lane' && !n.type?.includes('end') && !n.type?.includes('start')
    );
    const seqEdges = (rawDiagram.edges || []).filter((e) => e.flowType !== 'message');
    const deadEnd = flowNodes.find((n) => !seqEdges.some((e) => e.source === n.id));
    if (deadEnd) return deadEnd;
    return null;
  }, [rawDiagram]);

  const candidateNextSteps = useMemo(() => {
    if (!rawDiagram?.nodes || !unresolvedStep) return [];
    const tasks = rawDiagram.nodes.filter(
      (n) => (n.type === 'task' || n.type?.endsWith('-task')) && n.id !== unresolvedStep.id
    );
    return tasks.map((n) => ({
      id: n.id,
      label: n.data?.label || n.label || n.id,
    }));
  }, [rawDiagram, unresolvedStep]);

  const handleConnectUnresolvedStep = useCallback(
    (targetId) => {
      if (!rawDiagram || !unresolvedStep) return;
      const deep = JSON.parse(JSON.stringify(rawDiagram));
      if (targetId === '__end__') {
        let endNode = deep.nodes.find((n) => n.type?.includes('end'));
        if (!endNode) {
          endNode = {
            id: `end_${Date.now()}`,
            type: 'end-event',
            label: 'End',
            data: { label: 'End' },
          };
          deep.nodes.push(endNode);
        }
        deep.edges.push({
          id: `seq_${unresolvedStep.id}_${endNode.id}`,
          source: unresolvedStep.id,
          target: endNode.id,
          flowType: 'sequence',
          data: {},
        });
      } else {
        deep.edges.push({
          id: `seq_${unresolvedStep.id}_${targetId}`,
          source: unresolvedStep.id,
          target: targetId,
          flowType: 'sequence',
          data: {},
        });
      }
      const normalized = normalizeAndRepairBpmn(deep, { userDescription: description, lang: intakeLanguage });
      const validation = validateBpmn(normalized, { allowUnresolved: true });
      updateGuided((prev) => ({
        ...prev,
        rawDiagram: normalized,
        version: (prev.version || 1) + 1,
        validationResult: validation,
      }));
    },
    [rawDiagram, unresolvedStep, description, intakeLanguage, updateGuided]
  );

  const formatDecisionQuestion = (label) => {
    const clean = stripTrailingPunctuation(String(label || 'Decision')).trim();
    if (/^how often/i.test(clean)) return `${clean}?`;
    if (/^(is|are|does|do|can|should|will|has|have)\b/i.test(clean)) {
      return `How often ${clean.charAt(0).toLowerCase() + clean.slice(1)}?`;
    }
    return `How often is ${clean.toLowerCase()}?`;
  };

  const formatBranchOptionLabel = (rawLabel, idx) => {
    let lbl = String(rawLabel || `Option ${idx + 1}`).trim();
    lbl = lbl.replace(/\s*[-–—:]\s*(proceed|route|go|prepare|send|continue|take|handle).+$/i, '').trim();
    return stripTrailingPunctuation(lbl) || (idx === 0 ? 'Yes' : 'No');
  };

  const [loading, setLoading] = useState(false);
  const [loadingText, setLoadingText] = useState('Analyzing your process…');
  const [error, setError] = useState(null);

  // Synchronously compute layout whenever rawDiagram or version changes
  const layout = useMemo(() => {
    if (!rawDiagram) return null;
    return layoutAiDiagram(rawDiagram);
  }, [rawDiagram, version]);

  // Clarification state
  const [clarification, setClarification] = useState(null);
  const [clarificationHistory, setClarificationHistory] = useState([]);
  const [clarificationAnswer, setClarificationAnswer] = useState('');

  // Confirmed state (saved on Confirm)
  const [confirmedData, setConfirmedData] = useState(null);
  const [simulationReadyData, setSimulationReadyData] = useState(null);
  const [inlineCorrection, setInlineCorrection] = useState('');
  const [isConfirming, setIsConfirming] = useState(false);
  const isConfirmingRef = useRef(false);
  const isGeneratingRef = useRef(false);

  // Reset local flow state when guided state is reset to clean step 1
  useEffect(() => {
    if (step === 1 && (!description || !description.trim()) && !rawDiagram) {
      setClarification(null);
      setClarificationHistory([]);
      setClarificationAnswer('');
      setError(null);
      setConfirmedData(null);
      setSimulationReadyData(null);
      setInlineCorrection('');
      setIsConfirming(false);
      isConfirmingRef.current = false;
      isGeneratingRef.current = false;
    }
  }, [step, description, rawDiagram]);

  const handleGenerate = useCallback(
    async (textToSubmit, history = []) => {
      const prompt = textToSubmit || description;
      if (!prompt.trim() || loading || isGeneratingRef.current) return;
      isGeneratingRef.current = true;

      // Detection is only a suggestion: if differs with confidence >= 0.8, suggest banner
      const detected = detectLanguageWithConfidence(prompt);
      if (detected.language !== preferredLanguage && detected.confidence >= 0.8) {
        try {
          const dismissedCount = Number(localStorage.getItem('spot_dismiss_lang_' + detected.language) || 0);
          if (dismissedCount < 2) {
            setSuggestedLanguage(detected.language);
          }
        } catch {
          // ignore
        }
      }

      setLoading(true);
      setError(null);
      setClarification(null);
      setLoadingText(t('mappingProcess', preferredLanguage));

      try {
        const result = await generateAIProcess(prompt.trim(), history, preferredLanguage);

        if (result.type === 'clarification') {
          setClarification(result.question);
          setClarificationHistory([
            ...history,
            { role: 'user', content: prompt.trim() },
            { role: 'assistant', content: result.question },
          ]);
          return;
        }

        // Needs confirmation or standard diagram
        let raw = result.type === 'needs_confirmation' ? result.diagram : result;
        if (raw && (raw.type === 'spec' || (!raw.nodes && raw.pools))) {
          raw = compileBpmn(raw);
        }
        raw = normalizeAndRepairBpmn(raw, { userDescription: prompt.trim(), lang: preferredLanguage });
        raw = ensureDefaultBranchProbabilities(raw);
        const validation = validateBpmn(raw, { allowUnresolved: true });
        const finalRaw = validation.repaired || raw;

        updateGuided((prev) => ({
          rawDiagram: finalRaw,
          version: (prev.version || 1) + 1,
          validationResult: validation,
          currentStep: 1,
        }));
        setClarification(null);
      } catch (err) {
        console.error('Intake generation error:', err);
        setError(err.message || 'Unable to generate process. Please check your network or try again.');
      } finally {
        setLoading(false);
        isGeneratingRef.current = false;
      }
    },
    [description, loading, preferredLanguage, updateGuided]
  );

  const handleClarificationSubmit = useCallback(async () => {
    if (!clarificationAnswer.trim() || loading) return;

    const answer = clarificationAnswer.trim();
    setClarificationAnswer('');
    const updatedHistory = [
      ...clarificationHistory,
      { role: 'user', content: answer },
    ];
    setClarificationHistory(updatedHistory);

    const combinedPrompt = `${description}\nAdditional details: ${answer}`;
    await handleGenerate(combinedPrompt, updatedHistory);
  }, [clarificationAnswer, clarificationHistory, description, handleGenerate, loading]);

  const handleInlineCorrectionSubmit = useCallback(
    async (customText) => {
      const correction = (typeof customText === 'string' ? customText : inlineCorrection).trim();
      if (!correction || loading || !rawDiagram) return;

      setLoading(true);
      setError(null);
      setClarification(null);
      setLoadingText(t('updatingProcess', intakeLanguage));

      try {
        const correctionPrompt = `Current process diagram:\n${JSON.stringify(rawDiagram, null, 2)}\n\nWhat should change:\n${correction}`;
        const result = await generateAIProcess(correctionPrompt, clarificationHistory, intakeLanguage);

        if (result.type === 'clarification') {
          setClarification(result.question);
          setClarificationHistory((prev) => [
            ...prev,
            { role: 'user', content: correction },
            { role: 'assistant', content: result.question },
          ]);
          return;
        }

        let raw = result.type === 'needs_confirmation' ? result.diagram : result;
        if (raw && (raw.type === 'spec' || (!raw.nodes && raw.pools))) {
          raw = compileBpmn(raw);
        }
        raw = normalizeAndRepairBpmn(raw, { userDescription: `${description} ${correction}`, lang: intakeLanguage });
        raw = ensureDefaultBranchProbabilities(raw);
        const validation = validateBpmn(raw, { allowUnresolved: true });
        const finalRaw = validation.repaired || raw;

        updateGuided((prev) => ({
          rawDiagram: finalRaw,
          version: (prev.version || 1) + 1,
          validationResult: validation,
        }));

        if (!customText) {
          setInlineCorrection('');
        }
      } catch (err) {
        console.error('Correction update error:', err);
        setError(err.message || 'Unable to update process diagram.');
      } finally {
        setLoading(false);
      }
    },
    [inlineCorrection, loading, rawDiagram, clarificationHistory, intakeLanguage, updateGuided]
  );

  const handleBranchProbChange = useCallback(
    (changedIdx, rawVal, branches) => {
      let val = rawVal === '' ? '' : parseInt(rawVal, 10);
      if (isNaN(val)) val = '';
      if (typeof val === 'number') {
        val = Math.max(0, Math.min(100, val));
      }

      const newProbs = { ...branchProbs };
      newProbs[changedIdx] = val;

      if (branches.length === 2 && autoBalance && val !== '' && typeof val === 'number') {
        const otherIdx = changedIdx === 0 ? 1 : 0;
        newProbs[otherIdx] = Math.max(0, Math.min(100, 100 - val));
      }

      setBranchProbs(newProbs);
      setEditedBranches((prev) => new Set([...prev, changedIdx]));

      if (rawDiagram) {
        const updatedEdges = (rawDiagram.edges || []).map((e) => {
          const bIdx = branches.findIndex((b) => b.edgeId === e.id);
          if (bIdx !== -1 && newProbs[bIdx] !== undefined && typeof newProbs[bIdx] === 'number') {
            const probDecimal = Number((newProbs[bIdx] / 100).toFixed(4));
            const wasManuallyEdited = editedBranches.has(bIdx) || bIdx === changedIdx;
            return {
              ...e,
              probability: probDecimal,
              data: {
                ...(e.data || {}),
                probability: probDecimal,
                probabilityEstimated: !wasManuallyEdited,
              },
            };
          }
          return e;
        });

        const updatedDiagram = {
          ...rawDiagram,
          edges: updatedEdges,
        };

        const newValidation = validateBpmn(updatedDiagram);
        updateGuided((prev) => ({
          ...prev,
          rawDiagram: updatedDiagram,
          version: (prev.version || 1) + 1,
          validationResult: newValidation,
        }));
      }
    },
    [branchProbs, autoBalance, rawDiagram, editedBranches, updateGuided]
  );

  const handleAutoBalance = useCallback(() => {
    if (!activeDecisionGateway || !Array.isArray(activeDecisionGateway.branches) || activeDecisionGateway.branches.length === 0) return;
    const branches = activeDecisionGateway.branches;
    const currentVals = branches.map((_, idx) => {
      const v = branchProbs[idx];
      return typeof v === 'number' && !isNaN(v) ? Math.max(0, v) : 0;
    });
    const sum = currentVals.reduce((acc, v) => acc + v, 0);
    const newProbs = {};
    if (sum <= 0) {
      const equalShare = Math.floor(100 / branches.length);
      let running = 0;
      branches.forEach((_, idx) => {
        if (idx === branches.length - 1) {
          newProbs[idx] = 100 - running;
        } else {
          newProbs[idx] = equalShare;
          running += equalShare;
        }
      });
    } else {
      let running = 0;
      branches.forEach((_, idx) => {
        if (idx === branches.length - 1) {
          newProbs[idx] = Math.max(0, 100 - running);
        } else {
          const normalized = Math.round((currentVals[idx] / sum) * 100);
          newProbs[idx] = normalized;
          running += normalized;
        }
      });
    }
    setBranchProbs(newProbs);
    if (rawDiagram && Array.isArray(rawDiagram.edges)) {
      const updatedEdges = rawDiagram.edges.map((e) => {
        const brIdx = branches.findIndex((b) => b.edgeId === e.id);
        if (brIdx !== -1 && newProbs[brIdx] != null) {
          const frac = Number((newProbs[brIdx] / 100).toFixed(2));
          return {
            ...e,
            probability: frac,
            data: { ...(e.data || {}), probability: frac },
          };
        }
        return e;
      });
      const patchedDiagram = { ...rawDiagram, edges: updatedEdges };
      const newValidation = validateBpmn(patchedDiagram, { allowUnresolved: true });
      updateGuided((prev) => ({
        ...prev,
        rawDiagram: patchedDiagram,
        version: (prev.version || 1) + 1,
        validationResult: newValidation,
      }));
    }
  }, [activeDecisionGateway, branchProbs, rawDiagram, updateGuided]);

  const handleFixForMe = useCallback(() => {
    if (!rawDiagram || loading) return;

    let repairedDiagram = JSON.parse(JSON.stringify(rawDiagram));

    // 1. If there's a hidden structural quality check dead end, wire it back to previous task
    if (hiddenStructuralIssues.length > 0) {
      const issue = hiddenStructuralIssues[0];
      if (issue.loopBackTargetId) {
        repairedDiagram.edges = (repairedDiagram.edges || []).map((e) => {
          if (e.id === issue.edgeId) {
            return {
              ...e,
              target: issue.loopBackTargetId,
            };
          }
          return e;
        });
      }
    }

    // 2. Run deterministic normalizer (pure code, not an AI call)
    repairedDiagram = normalizeAndRepairBpmn(repairedDiagram, {
      userDescription: description,
      lang: intakeLanguage,
    });
    repairedDiagram = ensureDefaultBranchProbabilities(repairedDiagram);

    // 3. Re-validate
    const val = validateBpmn(repairedDiagram, { allowUnresolved: true });
    const finalClean = val.repaired || repairedDiagram;
    const finalVal = validateBpmn(finalClean, { allowUnresolved: true });

    updateGuided((prev) => ({
      ...prev,
      rawDiagram: finalClean,
      version: (prev.version || 1) + 1,
      validationResult: finalVal,
    }));
  }, [rawDiagram, loading, hiddenStructuralIssues, description, intakeLanguage, updateGuided]);

  const handleSwitchToChatClick = useCallback(() => {
    if (!onSwitchToChat) return;
    onSwitchToChat({
      rawDiagram,
      layout,
      text: description,
      summary: rawDiagram?.summary,
    });
  }, [onSwitchToChat, rawDiagram, layout, description]);

  const handleRemoveInferred = useCallback((nodeId) => {
    if (!rawDiagram) return;
    const deep = JSON.parse(JSON.stringify(rawDiagram));
    const edges = Array.isArray(deep.edges) ? deep.edges : (Array.isArray(deep.connections) ? deep.connections : []);

    const inEdges = edges.filter(e => (e.target || e.toId) === nodeId);
    const outEdges = edges.filter(e => (e.source || e.fromId) === nodeId);

    const newEdges = edges.filter(e => (e.source || e.fromId) !== nodeId && (e.target || e.toId) !== nodeId);

    inEdges.forEach((inE, inIdx) => {
      outEdges.forEach((outE, outIdx) => {
        const src = inE.source || inE.fromId;
        const tgt = outE.target || outE.toId;
        if (src && tgt && src !== tgt) {
          newEdges.push({
            id: `edge_reconnect_${src}_${tgt}_${Date.now()}_${inIdx}_${outIdx}`,
            source: src,
            target: tgt,
            flowType: inE.flowType || outE.flowType || 'sequence',
            data: { ...(inE.data || {}), ...(outE.data || {}) },
          });
        }
      });
    });

    deep.nodes = (deep.nodes || []).filter(n => n.id !== nodeId);
    deep.edges = newEdges;

    const validation = validateBpmn(deep);
    const finalRaw = validation.repaired || deep;

    updateGuided(prev => ({
      rawDiagram: finalRaw,
      version: (prev.version || 1) + 1,
      validationResult: validation,
      keptSteps: (prev.keptSteps || []).filter(id => id !== nodeId),
    }));
  }, [rawDiagram, updateGuided]);

  const handleKeepInferred = useCallback((nodeId) => {
    if (!rawDiagram) return;
    const deep = JSON.parse(JSON.stringify(rawDiagram));
    deep.nodes = (deep.nodes || []).map(n => {
      if (n.id === nodeId) {
        return {
          ...n,
          kept: true,
          data: {
            ...n.data,
            kept: true,
            duration: 0,
            duration_min: null,
            duration_max: null,
            resources: {},
            resource: null,
          },
        };
      }
      return n;
    });

    const validation = validateBpmn(deep);
    const finalRaw = validation.repaired || deep;

    updateGuided(prev => ({
      rawDiagram: finalRaw,
      version: (prev.version || 1) + 1,
      validationResult: validation,
      keptSteps: [...new Set([...(prev.keptSteps || []), nodeId])],
    }));
  }, [rawDiagram, updateGuided]);

  const handleConfirm = useCallback(async () => {
    if (!rawDiagram || isConfirmBlocked || isConfirming || isConfirmingRef.current || loading) return;

    isConfirmingRef.current = true;
    setIsConfirming(true);
    setError(null);

    try {
      // Check if any user-described task still needs duration before applying to canvas
      const rawTasks = (rawDiagram.nodes || []).filter(
        (n) => n.type === 'task' && n.origin !== 'structural' && n.origin !== 'inferred' && !n.data?.isStructural
      );
      const missingDurations = rawTasks.filter((n) => {
        const d = n.data?.duration ?? n.duration;
        const dMin = n.data?.duration_min ?? n.duration_min;
        return (d == null || isNaN(Number(d))) && (dMin == null || isNaN(Number(dMin)));
      });
      if (missingDurations.length > 0) {
        updateGuided({ currentStep: 2 });
        setError(
          intakeLanguage === 'ur-roman'
            ? `${missingDurations.length} steps ke liye waqt darj karein canvas par kholne se pehle.`
            : `${missingDurations.length} task${missingDurations.length > 1 ? 's' : ''} still need a duration before applying to the canvas.`
        );
        return;
      }

      // 1. Take already-repaired model from state
      let modelToApply = rawDiagram;

      // 2. Run normalization and validation on the model immediately before loading
      modelToApply = normalizeAndRepairBpmn(modelToApply, {
        userDescription: description,
        lang: intakeLanguage,
      });
      modelToApply = ensureDefaultBranchProbabilities(modelToApply);
      let validation = validateBpmn(modelToApply, { allowUnresolved: true });
      if (validation.repaired) {
        modelToApply = validation.repaired;
      }

      if (validation.errors && validation.errors.length > 0) {
        modelToApply = normalizeAndRepairBpmn(modelToApply, {
          userDescription: description,
          lang: intakeLanguage,
        });
        modelToApply = ensureDefaultBranchProbabilities(modelToApply);
        validation = validateBpmn(modelToApply, { allowUnresolved: true });
        if (validation.repaired) {
          modelToApply = validation.repaired;
        }
      }

      const finalRaw = validation.repaired || modelToApply;
      const finalLayout = layoutAiDiagram(finalRaw);

      // 3. After confirm, assert the canvas has nodes and connections; if empty, show error instead of a blank canvas
      const canvasNodes = finalLayout?.elements || [];
      const canvasConnections = finalLayout?.connections || [];
      if (!canvasNodes || canvasNodes.length === 0 || !canvasConnections || canvasConnections.length === 0) {
        const friendlyMsg = validation.errors?.[0] ? friendlyError(validation.errors[0], intakeLanguage, modelToApply) : null;
        setError(friendlyMsg || t('confirmError', intakeLanguage) || "We couldn't open your process, tap to try again");
        return;
      }

      const confirmedPayload = {
        rawDiagram: finalRaw,
        layout: finalLayout,
        description,
        repairs: validation.repairs || [],
        confirmedAt: new Date().toISOString(),
      };
      setConfirmedData(confirmedPayload);

      // 4. Load onto canvas
      if (onApplyDiagram && finalLayout) {
        onApplyDiagram(finalLayout.elements, finalLayout.connections, finalLayout.resources);
      }
      if (onConfirmApply) {
        onConfirmApply(finalRaw, validation.repairs || []);
      }

      updateGuided({
        rawDiagram: finalRaw,
        validationResult: validation,
        currentStep: 2,
      });
    } catch (err) {
      console.error('Confirm error:', err);
      setError(t('confirmError', intakeLanguage) || "We couldn't open your process, tap to try again");
    } finally {
      setIsConfirming(false);
      isConfirmingRef.current = false;
    }
  }, [
    rawDiagram,
    isConfirmBlocked,
    isConfirming,
    loading,
    description,
    intakeLanguage,
    onApplyDiagram,
    onConfirmApply,
    updateGuided,
  ]);

  const handleApplyAutoRepair = useCallback(() => {
    if (!rawDiagram) return;
    const validation = validateBpmn(rawDiagram);
    if (validation.repaired) {
      const repairedLayout = layoutAiDiagram(validation.repaired);
      const confirmedPayload = {
        rawDiagram: validation.repaired,
        layout: repairedLayout,
        description,
        repairs: validation.repairs || [],
        confirmedAt: new Date().toISOString(),
      };
      setConfirmedData(confirmedPayload);

      if (onApplyDiagram && repairedLayout) {
        onApplyDiagram(repairedLayout.elements, repairedLayout.connections, repairedLayout.resources);
      }

      updateGuided(prev => ({
        rawDiagram: validation.repaired,
        version: (prev.version || 1) + 1,
        validationResult: { errors: [], repairs: validation.repairs },
        currentStep: 2,
      }));
    }
  }, [rawDiagram, description, onApplyDiagram, updateGuided]);

  const handleIntakeComplete = useCallback(
    (answers) => {
      const targetDiagram = confirmedData?.rawDiagram || rawDiagram;
      if (!targetDiagram) return;

      const { patched, simulationConfig, assumptions: intakeAssumptions } = applyIntakeToRawDiagram(
        targetDiagram,
        answers
      );

      const validation = validateBpmn(patched);
      const finalDiagram = validation.repaired || patched;
      const finalRepairs = validation.repairs || [];

      if (typeof window !== 'undefined') {
        try {
          localStorage.setItem('spot:simulationConfig', JSON.stringify(simulationConfig));
          localStorage.setItem('spot:goal', simulationConfig?.goal || 'waiting');
          if (simulationConfig?.arrival_rate) {
            localStorage.setItem('spot:arrivalRate', String(simulationConfig.arrival_rate));
          }
          if (simulationConfig?.arrival_gap_minutes) {
            localStorage.setItem('spot:arrivalValue', String(simulationConfig.arrival_gap_minutes));
          }
          const anySalaryEst =
            intakeAssumptions.some(
              (a) =>
                a.estimated &&
                (a.field === 'costs' || a.field?.includes('salary') || a.text?.toLowerCase().includes('salary'))
            ) ||
            (finalDiagram.resources || []).some(
              (r) => r.type === 'staff' && (r.costSource === 'assumed' || r.salaryEstimated)
            );
          localStorage.setItem('spot:anySalaryEstimated', anySalaryEst ? 'true' : 'false');
        } catch (e) {
          console.warn('Could not persist simulation config to localStorage:', e);
        }
      }

      const newLayout = layoutAiDiagram(finalDiagram);
      setSimulationReadyData({
        patched: finalDiagram,
        simulationConfig,
        assumptions: intakeAssumptions,
        repairs: finalRepairs,
        validationErrors: validation.errors || [],
        layout: newLayout,
        answers,
      });

      updateGuided({
        answers,
        rawDiagram: finalDiagram,
        validationResult: validation,
        currentStep: 3,
      });
    },
    [confirmedData, rawDiagram, updateGuided]
  );

  const summaryCounts = useMemo(() => {
    const diag = simulationReadyData?.patched || confirmedData?.rawDiagram || rawDiagram;
    if (!diag || !Array.isArray(diag.nodes)) {
      return { steps: 0, decisions: 0, roles: 0, hasEstimated: false };
    }
    const nodes = diag.nodes;
    const steps = nodes.filter((n) => n.type === 'task' || n.type?.endsWith('-task')).length;
    const decisions = nodes.filter((n) => n.type?.includes('gateway')).length;

    const laneRoles = new Set();
    nodes.forEach((n) => {
      const l = n.lane || n.data?.lane;
      if (l && typeof l === 'string' && l.trim() !== '') {
        laneRoles.add(l.trim());
      }
    });
    const staffRes = (diag.resources || []).filter((r) => r.type === 'staff').length;
    const roles = laneRoles.size > 0 ? laneRoles.size : (staffRes > 0 ? staffRes : 1);

    const hasEstimated =
      nodes.some(
        (n) =>
          n.data?.estimated === true ||
          n.data?.duration_source === 'assumed' ||
          n.estimated === true
      ) ||
      (diag.edges || []).some((e) => e.data?.probabilityEstimated === true) ||
      (simulationReadyData?.assumptions || []).some((a) => a.estimated === true);

    return { steps, decisions, roles, hasEstimated };
  }, [simulationReadyData, confirmedData, rawDiagram]);

  const handleRunSimulation = useCallback(async () => {
    if (isSimulatingNav) return;
    setIsSimulatingNav(true);
    try {
      const targetDiagram = simulationReadyData?.patched || confirmedData?.rawDiagram || rawDiagram;
      const layout =
        simulationReadyData?.layout ||
        confirmedData?.layout ||
        (targetDiagram ? layoutAiDiagram(targetDiagram) : null);

      if (!targetDiagram || !layout) {
        navigate('/simulate');
        return;
      }

      // Sanitize resources
      const rawRes = layout.resources || targetDiagram.resources || [];
      const sanitizedResources = (Array.isArray(rawRes) ? rawRes : []).map((r) => {
        const cleanName = r.displayName || r.name || r.id || 'Staff / Specialist';
        return {
          ...r,
          id: cleanName,
          name: cleanName,
          displayName: cleanName,
          payloadKey: cleanName,
          type: r.type || 'staff',
          quantity: Number(r.quantity) || 1,
        };
      });

      const titleToSave = targetDiagram.title || 'AI Generated Process';

      // Persist locally first
      if (typeof window !== 'undefined') {
        try {
          localStorage.setItem(
            'spot:model:nodes',
            JSON.stringify({ nodes: layout.elements, connections: layout.connections })
          );
          localStorage.setItem('spot:globalResources', JSON.stringify(sanitizedResources));
          localStorage.setItem('spot:processTitle', titleToSave);
        } catch (e) {
          console.warn('Could not save model to localStorage:', e);
        }
      }

      // Update parent diagram state
      if (onConfirmApply) {
        onConfirmApply(targetDiagram, simulationReadyData?.repairs || []);
      } else if (onApplyDiagram) {
        onApplyDiagram(layout.elements, layout.connections, sanitizedResources);
      }

      // Persist to backend (same path Model page uses), and await resolution
      let savedId = null;
      if (typeof onSaveAndSimulate === 'function') {
        try {
          savedId = await onSaveAndSimulate({
            elements: layout.elements,
            connections: layout.connections,
            title: titleToSave,
            resources: sanitizedResources,
          });
        } catch (e) {
          console.warn('onSaveAndSimulate failed:', e);
        }
      } else {
        const token =
          typeof window !== 'undefined'
            ? localStorage.getItem('spot_token') || sessionStorage.getItem('spot_token')
            : null;
        if (token) {
          try {
            const existingId = localStorage.getItem('spot:processId');
            let res;
            if (existingId) {
              try {
                res = await updateProcess(
                  existingId,
                  layout.elements,
                  layout.connections,
                  titleToSave,
                  sanitizedResources
                );
              } catch (err) {
                const missingProcess =
                  err?.status === 404 || /Process not found/i.test(err?.message || '');
                if (missingProcess) {
                  res = await saveProcess(
                    layout.elements,
                    layout.connections,
                    titleToSave,
                    sanitizedResources
                  );
                }
              }
            } else {
              res = await saveProcess(
                layout.elements,
                layout.connections,
                titleToSave,
                sanitizedResources
              );
            }
            savedId = res?.process?._id || res?.process?.id || existingId;
          } catch (e) {
            console.warn('direct backend save failed:', e);
          }
        }
      }

      if (savedId) {
        localStorage.setItem('spot:processId', savedId);
        navigate(`/simulate?processId=${savedId}&autorun=true`);
      } else {
        navigate('/simulate?autorun=true');
      }
    } catch (err) {
      console.error('Error during run simulation handler:', err);
      navigate('/simulate?autorun=true');
    } finally {
      setIsSimulatingNav(false);
    }
  }, [
    isSimulatingNav,
    simulationReadyData,
    confirmedData,
    rawDiagram,
    onConfirmApply,
    onApplyDiagram,
    onSaveAndSimulate,
    navigate,
  ]);

  const handleReset = useCallback(() => {
    if (onStartOver) {
      onStartOver();
      return;
    }
    updateGuided({
      flowText: '',
      rawDiagram: null,
      version: 1,
      keptSteps: [],
      answers: null,
      currentStep: 1,
      validationResult: { errors: [], repairs: [] },
    });
    setClarification(null);
    setClarificationHistory([]);
    setClarificationAnswer('');
    setError(null);
    setConfirmedData(null);
    setSimulationReadyData(null);
    setInlineCorrection('');
  }, [onStartOver, updateGuided]);

  return (
    <div
      style={{
        flex: 1,
        overflowY: step === 2 ? 'hidden' : 'auto',
        display: 'flex',
        flexDirection: 'column',
        background: 'linear-gradient(180deg, #fafafa 0%, #fff 100%)',
      }}
    >
      {/* Step Indicator Header */}
      <div
        style={{
          padding: '10px 14px',
          borderBottom: '1px solid #f3f4f6',
          background: '#fff',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          flexShrink: 0,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <div
            style={{
              width: 20,
              height: 20,
              borderRadius: '50%',
              background: step > 1 ? '#10b981' : '#4f46e5',
              color: '#fff',
              fontSize: 11,
              fontWeight: 700,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            {step === 3 ? <Check size={12} /> : step}
          </div>
          <span style={{ fontSize: 12, fontWeight: 600, color: '#111827' }}>
            {step === 1
              ? t('step1Title', intakeLanguage)
              : step === 2
              ? t('step2Title', intakeLanguage)
              : t('step3Title', intakeLanguage)}
          </span>
        </div>
        <span style={{ fontSize: 11, color: '#6b7280', fontWeight: 500 }}>
          {t('stepOf', intakeLanguage, step, 3)}
        </span>
      </div>

      {/* Language Suggestion Banner */}
      {suggestedLanguage && (
        <div style={{
          margin: '10px 16px 0',
          padding: '10px 14px',
          background: '#fffbeb',
          border: '1px solid #fde68a',
          borderRadius: 12,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 12,
          fontSize: 12,
          color: '#92400e',
          boxShadow: '0 1px 2px rgba(0,0,0,0.04)'
        }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <AlertCircle size={15} color="#d97706" style={{ flexShrink: 0 }} />
            <span style={{ fontWeight: 500 }}>
              {getSuggestionBanner(suggestedLanguage, preferredLanguage).message}
            </span>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
            <button
              type="button"
              onClick={() => {
                setLanguage(suggestedLanguage);
                setSuggestedLanguage(null);
              }}
              style={{
                padding: '4px 10px',
                background: '#5E43F3',
                color: '#fff',
                borderRadius: 6,
                fontWeight: 600,
                border: 'none',
                cursor: 'pointer',
                fontSize: 11
              }}
            >
              {getSuggestionBanner(suggestedLanguage, preferredLanguage).yes}
            </button>
            <button
              type="button"
              onClick={() => {
                try {
                  const count = Number(localStorage.getItem('spot_dismiss_lang_' + suggestedLanguage) || 0) + 1;
                  localStorage.setItem('spot_dismiss_lang_' + suggestedLanguage, String(count));
                } catch {
                  // ignore
                }
                setSuggestedLanguage(null);
              }}
              style={{
                padding: '4px 8px',
                background: 'transparent',
                color: '#92400e',
                borderRadius: 6,
                fontWeight: 500,
                border: 'none',
                cursor: 'pointer',
                fontSize: 11
              }}
            >
              {getSuggestionBanner(suggestedLanguage, preferredLanguage).no}
            </button>
          </div>
        </div>
      )}

      {step === 2 ? (
        <div style={{ flex: 1, display: 'flex', flexDirection: 'column', minHeight: 0 }}>
          <IntakeScreens
            rawDiagram={confirmedData?.rawDiagram || rawDiagram}
            onComplete={handleIntakeComplete}
            onBack={() => updateGuided({ currentStep: 1 })}
            lang={intakeLanguage}
          />
        </div>
      ) : (
        <div style={{ padding: '14px 14px', display: 'flex', flexDirection: 'column', gap: 14 }}>
          {step === 1 ? (
          <>
            {/* Step 1 Introduction */}
            <div>
              <h3 style={{ fontSize: 13.5, fontWeight: 700, color: '#111827', margin: '0 0 4px' }}>
                {t('describeProcess', intakeLanguage, user?.businessType)}
              </h3>
              <p style={{ fontSize: 12, color: '#6b7280', margin: 0, lineHeight: 1.5 }}>
                {t('describeProcessHelp', intakeLanguage)}
              </p>
            </div>

            {/* Main Textarea */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <div
                style={{
                  border: '1.5px solid #e0e7ff',
                  borderRadius: 12,
                  background: '#fff',
                  padding: '10px 12px',
                  transition: 'border-color 0.15s, box-shadow 0.15s',
                }}
                onFocusCapture={(e) => {
                  e.currentTarget.style.borderColor = '#818cf8';
                  e.currentTarget.style.boxShadow = '0 0 0 3px rgba(129,140,248,0.15)';
                }}
                onBlurCapture={(e) => {
                  e.currentTarget.style.borderColor = '#e0e7ff';
                  e.currentTarget.style.boxShadow = 'none';
                }}
              >
                <textarea
                  value={description}
                  maxLength={2000}
                  onChange={(e) => updateGuided({ flowText: e.target.value })}
                  placeholder={t('placeholder', intakeLanguage, user?.businessType)}
                  rows={4}
                  disabled={loading}
                  style={{
                    width: '100%',
                    fontSize: 13,
                    lineHeight: 1.55,
                    border: 'none',
                    outline: 'none',
                    resize: 'vertical',
                    minHeight: 90,
                    maxHeight: 200,
                    color: '#111827',
                    fontFamily: 'Inter, system-ui, sans-serif',
                    background: 'transparent',
                  }}
                />
              </div>
              {description && description.length >= 2000 && (
                <div style={{ color: '#dc2626', fontSize: 12, marginTop: 4, fontWeight: 500 }}>
                  Description cannot exceed 2000 characters.
                </div>
              )}

              {/* Starter example chips */}
              {!rawDiagram && !loading && (
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5, marginTop: 2 }}>
                  <span style={{ fontSize: 10.5, color: '#9ca3af', alignSelf: 'center', marginRight: 2 }}>
                    {t('tryLabel', intakeLanguage)}
                  </span>
                  {EXAMPLE_DESCRIPTIONS.map((ex) => (
                    <button
                      key={ex.label}
                      onClick={() => updateGuided({ flowText: ex.text })}
                      style={{
                        padding: '3px 8px',
                        borderRadius: 14,
                        border: '1px solid #e0e7ff',
                        background: '#f5f3ff',
                        color: '#6d28d9',
                        fontSize: 10.5,
                        cursor: 'pointer',
                        fontWeight: 500,
                      }}
                    >
                      {ex.label}
                    </button>
                  ))}
                </div>
              )}
            </div>

            {/* Action Button */}
            {!rawDiagram && !loading && (
              <button
                onClick={() => handleGenerate(description)}
                disabled={!description.trim() || description.length > 2000 || loading}
                style={{
                  width: '100%',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 8,
                  padding: '10px 0',
                  borderRadius: 10,
                  border: 'none',
                  cursor: !description.trim() || description.length > 2000 ? 'not-allowed' : 'pointer',
                  background: !description.trim() || description.length > 2000
                    ? '#e0e7ff'
                    : 'linear-gradient(135deg, #4f46e5, #7c3aed)',
                  color: !description.trim() || description.length > 2000 ? '#a5b4fc' : '#fff',
                  fontSize: 13,
                  fontWeight: 600,
                  boxShadow: !description.trim() ? 'none' : '0 2px 8px rgba(99,102,241,0.25)',
                  transition: 'all 0.15s ease',
                }}
              >
                <Wand2 size={15} /> {t('showProcessBtn', intakeLanguage)}
              </button>
            )}

            {/* Loading State */}
            {loading && (
              <div
                style={{
                  background: '#f5f3ff',
                  border: '1px solid #ddd6fe',
                  borderRadius: 12,
                  padding: '20px 16px',
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 10,
                  textAlign: 'center',
                }}
              >
                <Loader2
                  size={26}
                  color="#7c3aed"
                  style={{ animation: 'spin 1s linear infinite' }}
                />
                <div>
                  <div style={{ fontSize: 13, fontWeight: 600, color: '#5b21b6' }}>
                    {loadingText || t('mappingProcess', intakeLanguage)}
                  </div>
                  <div style={{ fontSize: 11, color: '#7c3aed', marginTop: 3 }}>
                    {t('identifyingSteps', intakeLanguage)}
                  </div>
                </div>
              </div>
            )}

            {/* Error State */}
            {error && (
              <div
                style={{
                  display: 'flex',
                  gap: 10,
                  alignItems: 'flex-start',
                  background: '#fef2f2',
                  border: '1px solid #fecaca',
                  borderRadius: 10,
                  padding: '10px 12px',
                  fontSize: 12,
                  color: '#b91c1c',
                }}
              >
                <AlertCircle size={16} style={{ flexShrink: 0, marginTop: 1 }} />
                <div style={{ flex: 1 }}>
                  <div style={{ fontWeight: 600, marginBottom: 2 }}>{t('generationIssue', intakeLanguage)}</div>
                  <div style={{ lineHeight: 1.4 }}>{error}</div>
                  <button
                    onClick={() => handleGenerate(description)}
                    style={{
                      marginTop: 8,
                      padding: '4px 10px',
                      borderRadius: 6,
                      border: '1px solid #fca5a5',
                      background: '#fff',
                      color: '#b91c1c',
                      fontSize: 11,
                      fontWeight: 600,
                      cursor: 'pointer',
                    }}
                  >
                    {t('tryAgain', intakeLanguage)}
                  </button>
                </div>
              </div>
            )}

            {/* Clarification State */}
            {clarification && !loading && (
              <div
                style={{
                  background: '#fff',
                  border: '1.5px solid #ddd6fe',
                  borderRadius: 12,
                  overflow: 'hidden',
                  boxShadow: '0 2px 10px rgba(124,58,237,0.08)',
                }}
              >
                <div
                  style={{
                    padding: '8px 12px',
                    background: '#ede9fe',
                    borderBottom: '1px solid #ddd6fe',
                    display: 'flex',
                    alignItems: 'center',
                    gap: 6,
                  }}
                >
                  <Sparkles size={13} color="#6d28d9" />
                  <span style={{ fontSize: 12, fontWeight: 600, color: '#5b21b6' }}>
                    {t('oneDetailNeeded', intakeLanguage)}
                  </span>
                </div>

                <div style={{ padding: '12px 12px', display: 'flex', flexDirection: 'column', gap: 10 }}>
                  <div
                    style={{
                      background: '#f5f3ff',
                      borderRadius: '4px 12px 12px 12px',
                      padding: '10px 12px',
                      fontSize: 12.5,
                      lineHeight: 1.5,
                      color: '#374151',
                    }}
                  >
                    {clarification}
                  </div>

                  <div style={{ display: 'flex', gap: 6 }}>
                    <input
                      type="text"
                      value={clarificationAnswer}
                      onChange={(e) => setClarificationAnswer(e.target.value)}
                      placeholder={t('typeYourAnswer', intakeLanguage)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') handleClarificationSubmit();
                      }}
                      style={{
                        flex: 1,
                        padding: '7px 10px',
                        borderRadius: 8,
                        border: '1px solid #ddd6fe',
                        fontSize: 12.5,
                        outline: 'none',
                        color: '#111827',
                      }}
                    />
                    <button
                      onClick={handleClarificationSubmit}
                      disabled={!clarificationAnswer.trim() || loading}
                      style={{
                        padding: '7px 12px',
                        borderRadius: 8,
                        border: 'none',
                        cursor: !clarificationAnswer.trim() ? 'not-allowed' : 'pointer',
                        background: !clarificationAnswer.trim()
                          ? '#e0e7ff'
                          : 'linear-gradient(135deg, #4f46e5, #7c3aed)',
                        color: '#fff',
                        fontSize: 12,
                        fontWeight: 600,
                      }}
                    >
                      {t('answerBtn', intakeLanguage)}
                    </button>
                  </div>
                </div>
              </div>
            )}

            {/* Generated Diagram Preview & Decision Card */}
            {rawDiagram && layout && !loading && (() => {
              const statedTasks = (rawDiagram.nodes || []).filter(
                (n) => n.type === 'task' && n.origin !== 'inferred' && n.data?.origin !== 'inferred'
              );
              const inferredTasks = (rawDiagram.nodes || []).filter(
                (n) => n.type === 'task' && (n.origin === 'inferred' || n.data?.origin === 'inferred')
              );
              const statedCount = statedTasks.length;
              const inferredCount = inferredTasks.length;

              return (
                <div
                  style={{
                    border: '1px solid #e0e7ff',
                    borderRadius: 12,
                    background: '#f5f3ff',
                    overflow: 'hidden',
                    display: 'flex',
                    flexDirection: 'column',
                  }}
                >
                  {/* Header */}
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      padding: '8px 12px',
                      background: '#ede9fe',
                      borderBottom: '1px solid #ddd6fe',
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      <Wand2 size={13} color="#6d28d9" />
                      <span style={{ fontSize: 12, fontWeight: 600, color: '#5b21b6' }}>
                        {t('generatedProcessHeader', intakeLanguage, layout.elements?.filter((n) => n.type === 'task').length || 0)}
                      </span>
                    </div>
                    <button
                      onClick={() => handleGenerate(description)}
                      title="Regenerate diagram"
                      style={{
                        background: 'none',
                        border: 'none',
                        cursor: 'pointer',
                        padding: 2,
                        color: '#7c3aed',
                      }}
                    >
                      <RotateCcw size={13} />
                    </button>
                  </div>

                  {/* Above preview: You described N steps. AI added M. */}
                  <div
                    style={{
                      padding: '7px 12px',
                      background: '#faf5ff',
                      fontSize: 12,
                      fontWeight: 600,
                      color: '#6d28d9',
                      borderBottom: '1px solid #ede9fe',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                    }}
                  >
                    <span>{t('stepsSummary', intakeLanguage, statedCount, inferredCount)}</span>
                  </div>

                  {/* Readable Process Steps List (Module I2e) — side-by-side with preview when expanded */}
                  <div
                    style={{
                      display: 'flex',
                      flexDirection: isExpanded ? 'row' : 'column',
                      gap: isExpanded ? 16 : 0,
                      alignItems: isExpanded ? 'flex-start' : 'stretch',
                      padding: isExpanded ? 12 : 0,
                    }}
                  >
                    <div style={{ flex: isExpanded ? '1 1 50%' : '1 1 auto', minWidth: 0, width: '100%' }}>
                      <ProcessStepList
                        rawDiagram={rawDiagram}
                        version={version}
                        onKeepInferred={handleKeepInferred}
                        onRemoveInferred={handleRemoveInferred}
                        lang={intakeLanguage}
                      />
                    </div>
                    {isExpanded && layout && (
                      <div
                        style={{
                          flex: '1 1 50%',
                          minWidth: 0,
                          width: '100%',
                          border: '1px solid #e0e7ff',
                          borderRadius: 12,
                          overflow: 'hidden',
                          background: '#fff',
                        }}
                      >
                        <div
                          style={{
                            padding: '8px 12px',
                            background: '#ede9fe',
                            borderBottom: '1px solid #ddd6fe',
                            fontSize: 12,
                            fontWeight: 600,
                            color: '#5b21b6',
                          }}
                        >
                          Process Diagram Preview
                        </div>
                        <DiagramPreview
                          nodes={layout.elements}
                          connections={layout.connections}
                          version={version}
                        />
                      </div>
                    )}
                  </div>

                  {/* AI Summary note if present */}
                  {rawDiagram.summary && (
                    <div
                      style={{
                        padding: '8px 12px',
                        background: '#fff',
                        fontSize: 11.5,
                        color: '#4b5563',
                        lineHeight: 1.45,
                        borderTop: '1px solid #ede9fe',
                      }}
                    >
                      {rawDiagram.summary}
                    </div>
                  )}

                  {/* Inferred Tasks Keep / Remove Controls */}
                  {inferredTasks.length > 0 && (
                    <div
                      style={{
                        padding: '10px 12px',
                        background: '#faf5ff',
                        borderTop: '1px solid #ede9fe',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 8,
                      }}
                    >
                      <div style={{ fontSize: 11.5, fontWeight: 700, color: '#6d28d9', display: 'flex', alignItems: 'center', gap: 5 }}>
                        <Sparkles size={13} />
                        {t('aiAddedNoTime', intakeLanguage)}
                      </div>
                      {inferredTasks.map((task) => {
                        const isKept = task.kept || task.data?.kept;
                        const taskLabel = task.data?.label || task.label || task.id;
                        return (
                          <div
                            key={task.id}
                            style={{
                              background: '#fff',
                              border: isKept ? '1.5px solid #a78bfa' : '1px solid #e9d5ff',
                              borderRadius: 8,
                              padding: '7px 10px',
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'space-between',
                              gap: 8,
                            }}
                          >
                            <div style={{ flex: 1, minWidth: 0 }}>
                              <div style={{ fontSize: 12, fontWeight: 600, color: '#374151', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                                {taskLabel}
                              </div>
                              <div style={{ fontSize: 10.5, color: '#7c3aed', marginTop: 1 }}>
                                {isKept ? `${t('kept', intakeLanguage)} · 0 min` : t('aiAddedNoTime', intakeLanguage)}
                              </div>
                            </div>

                            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                              <button
                                onClick={() => handleKeepInferred(task.id)}
                                title="Keep step in process (leaves zero time until configured)"
                                style={{
                                  padding: '4px 8px',
                                  borderRadius: 6,
                                  border: isKept ? '1px solid #7c3aed' : '1px solid #ddd6fe',
                                  background: isKept ? '#7c3aed' : '#fff',
                                  color: isKept ? '#fff' : '#6d28d9',
                                  fontSize: 11,
                                  fontWeight: 600,
                                  cursor: 'pointer',
                                  display: 'flex',
                                  alignItems: 'center',
                                  gap: 3,
                                }}
                              >
                                <Check size={11} /> {isKept ? t('kept', intakeLanguage) : t('keep', intakeLanguage)}
                              </button>

                              <button
                                onClick={() => handleRemoveInferred(task.id)}
                                title="Remove step and reconnect process flow"
                                style={{
                                  padding: '4px 8px',
                                  borderRadius: 6,
                                  border: '1px solid #fecaca',
                                  background: '#fff',
                                  color: '#dc2626',
                                  fontSize: 11,
                                  fontWeight: 600,
                                  cursor: 'pointer',
                                  display: 'flex',
                                  alignItems: 'center',
                                  gap: 3,
                                }}
                              >
                                <Trash2 size={11} /> {t('remove', intakeLanguage)}
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}

                  {/* "What Changed" Auto-Repair Changelog (Collapsible with per-change Undo) */}
                  {rawDiagram?.repairChanges && rawDiagram.repairChanges.length > 0 && (
                    <div
                      style={{
                        padding: '10px 14px',
                        background: '#eff6ff',
                        borderTop: '1px solid #bfdbfe',
                        fontSize: 12,
                        color: '#1e40af',
                      }}
                    >
                      <div
                        onClick={() => setIsWhatChangedOpen((prev) => !prev)}
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          cursor: 'pointer',
                          userSelect: 'none',
                          fontWeight: 700,
                          color: '#1d4ed8',
                        }}
                      >
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                          <CheckCircle size={14} color="#2563eb" />
                          <span>{t('whatChangedHeader', intakeLanguage)}</span>
                        </div>
                        <span style={{ fontSize: 11, color: '#3b82f6' }}>
                          {isWhatChangedOpen ? '▲' : '▼'} ({rawDiagram.repairChanges.length})
                        </span>
                      </div>

                      {isWhatChangedOpen && (
                        <div style={{ marginTop: 8, display: 'flex', flexDirection: 'column', gap: 6 }}>
                          {rawDiagram.repairChanges.map((change) => (
                            <div
                              key={change.id}
                              style={{
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'space-between',
                                gap: 8,
                                background: '#fff',
                                padding: '6px 10px',
                                borderRadius: 6,
                                border: '1px solid #dbeafe',
                              }}
                            >
                              <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 6, flex: 1, minWidth: 0 }}>
                                <span style={{ color: '#1e3a8a', fontWeight: 500, fontSize: 11.5 }}>
                                  • {change.description}
                                </span>
                                {change.assumed && (
                                  <span
                                    style={{
                                      fontSize: 10,
                                      fontWeight: 600,
                                      background: '#e0e7ff',
                                      color: '#4338ca',
                                      padding: '1px 6px',
                                      borderRadius: 4,
                                      whiteSpace: 'nowrap',
                                    }}
                                  >
                                    {t('assumedBadge', intakeLanguage)}
                                  </span>
                                )}
                              </div>
                              <button
                                type="button"
                                onClick={() => handleUndoChange(change.id)}
                                style={{
                                  fontSize: 11,
                                  fontWeight: 600,
                                  color: '#4b5563',
                                  background: '#f3f4f6',
                                  border: '1px solid #d1d5db',
                                  padding: '2px 8px',
                                  borderRadius: 4,
                                  cursor: 'pointer',
                                }}
                              >
                                {t('undoChange', intakeLanguage)}
                              </button>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}

                  {/* Fallback Failure Case: Connect Unresolved Step with Simple Tap Choices */}
                  {unresolvedStep && (
                    <div
                      style={{
                        padding: '12px 14px',
                        background: '#fffbeb',
                        borderTop: '1px solid #fde68a',
                        fontSize: 12,
                        color: '#92400e',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 8,
                      }}
                    >
                      <div style={{ fontWeight: 700, display: 'flex', alignItems: 'center', gap: 6 }}>
                        <HelpCircle size={15} color="#d97706" />
                        <span>
                          {t('unresolvedStepPrompt', intakeLanguage, unresolvedStep.data?.label || unresolvedStep.label || 'this step')}
                        </span>
                      </div>
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 4 }}>
                        {candidateNextSteps.map((cand) => (
                          <button
                            key={cand.id}
                            type="button"
                            onClick={() => handleConnectUnresolvedStep(cand.id)}
                            style={{
                              padding: '5px 10px',
                              borderRadius: 6,
                              border: '1px solid #fcd34d',
                              background: '#fff',
                              color: '#78350f',
                              fontSize: 11.5,
                              fontWeight: 600,
                              cursor: 'pointer',
                            }}
                          >
                            → {cand.label}
                          </button>
                        ))}
                        <button
                          type="button"
                          onClick={() => handleConnectUnresolvedStep('__end__')}
                          style={{
                            padding: '5px 10px',
                            borderRadius: 6,
                            border: '1px solid #fcd34d',
                            background: '#fef3c7',
                            color: '#92400e',
                            fontSize: 11.5,
                            fontWeight: 700,
                            cursor: 'pointer',
                          }}
                        >
                          ✓ {t('finishEndProcess', intakeLanguage)}
                        </button>
                      </div>
                    </div>
                  )}

                  {/* Probability error notice if user entered percentages that don't add to 100 */}
                  {probSumError && (
                    <div
                      style={{
                        padding: '10px 14px',
                        background: '#fef2f2',
                        borderTop: '1px solid #fecaca',
                        fontSize: 12,
                        color: '#b91c1c',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 8,
                        fontWeight: 600,
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                        <AlertCircle size={15} />
                        <span>{probSumError}</span>
                      </div>
                      <button
                        type="button"
                        onClick={handleAutoBalance}
                        style={{
                          padding: '3px 9px',
                          borderRadius: 5,
                          border: 'none',
                          background: '#dc2626',
                          color: '#fff',
                          fontSize: 11,
                          fontWeight: 600,
                          cursor: 'pointer',
                          whiteSpace: 'nowrap',
                        }}
                      >
                        {t('autoBalanceTo100', intakeLanguage)}
                      </button>
                    </div>
                  )}

                  {/* Clean Decision Branches Card when decision gateway exists */}
                  {activeDecisionGateway && Array.isArray(activeDecisionGateway.branches) && activeDecisionGateway.branches.length > 0 && (
                    <div
                      style={{
                        padding: '10px 12px',
                        background: '#f8fafc',
                        borderTop: '1px solid #e2e8f0',
                        fontSize: 12,
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 6,
                      }}
                    >
                      <div style={{ fontSize: 11.5, fontWeight: 700, color: '#475569', display: 'flex', alignItems: 'center', gap: 6 }}>
                        <Sliders size={13} color="#6366f1" />
                        <span>{formatDecisionQuestion(activeDecisionGateway.label)}</span>
                      </div>

                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 14, alignItems: 'center' }}>
                        {activeDecisionGateway.branches.map((branch, bIdx) => {
                          const currentVal = currentBranchProbs[bIdx] !== undefined ? currentBranchProbs[bIdx] : '';
                          const branchLabel = formatBranchOptionLabel(branch.label, bIdx);
                          const isEstimated = !editedBranches.has(bIdx) && (branch.isEstimated !== false);

                          return (
                            <div key={branch.edgeId || bIdx} style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                              <span style={{ fontSize: 12, fontWeight: 600, color: '#374151' }}>
                                {branchLabel}:
                              </span>
                              <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                                <input
                                  type="number"
                                  min="0"
                                  max="100"
                                  value={currentVal}
                                  onChange={(e) =>
                                    handleBranchProbChange(bIdx, e.target.value, activeDecisionGateway.branches)
                                  }
                                  style={{
                                    width: 54,
                                    padding: '3px 6px',
                                    fontSize: 12,
                                    fontWeight: 600,
                                    borderRadius: 6,
                                    border: '1px solid #cbd5e1',
                                    textAlign: 'center',
                                    outline: 'none',
                                    color: '#111827',
                                    background: '#fff',
                                  }}
                                />
                                <span style={{ fontSize: 12, fontWeight: 600, color: '#64748b' }}>%</span>
                                {isEstimated && (
                                  <span
                                    style={{
                                      fontSize: 10,
                                      fontWeight: 500,
                                      color: '#6b7280',
                                      background: '#e2e8f0',
                                      padding: '1px 5px',
                                      borderRadius: 4,
                                    }}
                                  >
                                    {t('estimated', intakeLanguage)}
                                  </span>
                                )}
                              </div>
                            </div>
                          );
                        })}
                      </div>

                      {activeDecisionGateway.branches.length === 2 && (
                        <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 2 }}>
                          <label style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 10.5, color: '#64748b', cursor: 'pointer' }}>
                            <input
                              type="checkbox"
                              checked={autoBalance}
                              onChange={(e) => setAutoBalance(e.target.checked)}
                            />
                            {t('autoBalance', intakeLanguage)}
                          </label>
                        </div>
                      )}
                    </div>
                  )}

                  {/* Decision Block: "Does this match how your business works?" */}
                  <div
                    style={{
                      padding: '12px 12px',
                      borderTop: '1px solid #ddd6fe',
                      background: '#fff',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 8,
                    }}
                  >
                    <div style={{ fontSize: 12.5, fontWeight: 700, color: '#111827', textAlign: 'center' }}>
                      {t('doesThisMatchBusiness', intakeLanguage)}
                    </div>

                    {error && (
                      <div
                        style={{
                          padding: '8px 12px',
                          background: '#fef2f2',
                          border: '1px solid #fecaca',
                          borderRadius: 8,
                          fontSize: 12,
                          color: '#b91c1c',
                          display: 'flex',
                          alignItems: 'center',
                          gap: 6,
                          fontWeight: 500,
                        }}
                      >
                        <AlertCircle size={15} style={{ flexShrink: 0 }} />
                        <span style={{ flex: 1 }}>{error}</span>
                      </div>
                    )}

                    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                      {/* Confirm Button */}
                      <button
                        onClick={handleConfirm}
                        disabled={isConfirmBlocked || isConfirming || loading}
                        style={{
                          width: '100%',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          gap: 6,
                          padding: '9px 0',
                          borderRadius: 8,
                          border: (isConfirmBlocked || isConfirming || loading) ? '1px solid #d1d5db' : 'none',
                          cursor: (isConfirmBlocked || isConfirming || loading) ? 'not-allowed' : 'pointer',
                          background: (isConfirmBlocked || isConfirming || loading)
                            ? '#f3f4f6'
                            : 'linear-gradient(135deg, #10b981, #059669)',
                          color: (isConfirmBlocked || isConfirming || loading) ? '#9ca3af' : '#fff',
                          fontSize: 12.5,
                          fontWeight: 600,
                          boxShadow: (isConfirmBlocked || isConfirming || loading) ? 'none' : '0 1px 4px rgba(16,185,129,0.25)',
                        }}
                        title={confirmButtonLabel}
                      >
                        {isConfirming ? (
                          <>
                            <Loader2 size={14} className="animate-spin" />
                            <span>{t('updatingProcess', intakeLanguage) || 'Confirming...'}</span>
                          </>
                        ) : (
                          <>
                            <CheckCircle size={14} />
                            {confirmButtonLabel}
                          </>
                        )}
                      </button>
                    </div>

                    {/* Inline Box: "What should change?" (Module I2e) */}
                    <div
                      style={{
                        background: '#faf5ff',
                        border: '1.5px solid #ddd6fe',
                        borderRadius: 10,
                        padding: '10px 12px',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 8,
                        marginTop: 2,
                      }}
                    >
                      <label
                        htmlFor="inline-change-input"
                        style={{
                          fontSize: 12,
                          fontWeight: 700,
                          color: '#5b21b6',
                          display: 'flex',
                          alignItems: 'center',
                          gap: 5,
                        }}
                      >
                        <Wand2 size={13} color="#7c3aed" /> {t('whatShouldChange', intakeLanguage)}
                      </label>
                      <div style={{ display: 'flex', gap: 6 }}>
                        <input
                          id="inline-change-input"
                          type="text"
                          value={inlineCorrection}
                          onChange={(e) => setInlineCorrection(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' && inlineCorrection.trim() && !loading) {
                              e.preventDefault();
                              handleInlineCorrectionSubmit();
                            }
                          }}
                          placeholder={t('whatShouldChangePlaceholder', intakeLanguage)}
                          disabled={loading}
                          style={{
                            flex: 1,
                            padding: '7px 10px',
                            fontSize: 12,
                            borderRadius: 8,
                            border: '1px solid #c4b5fd',
                            background: '#fff',
                            outline: 'none',
                            color: '#111827',
                          }}
                        />
                        <button
                          type="button"
                          onClick={() => handleInlineCorrectionSubmit()}
                          disabled={!inlineCorrection.trim() || loading}
                          style={{
                            padding: '7px 14px',
                            borderRadius: 8,
                            border: 'none',
                            cursor: !inlineCorrection.trim() || loading ? 'not-allowed' : 'pointer',
                            background: !inlineCorrection.trim() || loading
                              ? '#e0e7ff'
                              : 'linear-gradient(135deg, #6366f1, #7c3aed)',
                            color: !inlineCorrection.trim() || loading ? '#a5b4fc' : '#fff',
                            fontSize: 12,
                            fontWeight: 600,
                            display: 'flex',
                            alignItems: 'center',
                            gap: 5,
                            transition: 'all 0.15s ease',
                          }}
                        >
                          {loading ? <Loader2 size={12} style={{ animation: 'spin 1s linear infinite' }} /> : <Sparkles size={12} />}
                          {t('update', intakeLanguage)}
                        </button>
                      </div>
                      <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: -2 }}>
                        <button
                          type="button"
                          onClick={handleSwitchToChatClick}
                          style={{
                            background: 'none',
                            border: 'none',
                            padding: 0,
                            color: '#7c3aed',
                            fontSize: 11,
                            fontWeight: 500,
                            textDecoration: 'underline',
                            cursor: 'pointer',
                          }}
                        >
                          {t('continueInChat', intakeLanguage)}
                        </button>
                      </div>
                    </div>

                    <button
                      onClick={handleReset}
                      style={{
                        background: 'none',
                        border: 'none',
                        color: '#9ca3af',
                        fontSize: 11,
                        cursor: 'pointer',
                        textAlign: 'center',
                        padding: '4px 0',
                      }}
                    >
                      {t('startOver', intakeLanguage)}
                    </button>
                  </div>
                </div>
              );
            })()}
          </>
        ) : (
          /* Step 3: Ready to Simulate */
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            {/* Next-Step CTA Summary Card */}
            <div
              style={{
                background: '#fff',
                border: '1.5px solid #10b981',
                borderRadius: 12,
                padding: '16px 16px',
                display: 'flex',
                flexDirection: 'column',
                gap: 10,
                boxShadow: '0 2px 8px rgba(16, 185, 129, 0.1)',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <div
                  style={{
                    width: 32,
                    height: 32,
                    borderRadius: '50%',
                    background: '#10b981',
                    color: '#fff',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    flexShrink: 0,
                  }}
                >
                  <CheckCircle size={18} />
                </div>
                <div style={{ fontSize: 13.5, fontWeight: 700, color: '#065f46', lineHeight: 1.35 }}>
                  {t('processReadySummary', intakeLanguage, summaryCounts.steps, summaryCounts.decisions, summaryCounts.roles)}
                </div>
              </div>

              {/* Action buttons: Run simulation & Edit process */}
              <div style={{ display: 'flex', gap: 8, marginTop: 4 }}>
                <button
                  type="button"
                  onClick={handleRunSimulation}
                  disabled={isSimulatingNav}
                  style={{
                    flex: 1,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: 6,
                    padding: '10px 14px',
                    borderRadius: 8,
                    border: 'none',
                    background: isSimulatingNav ? '#9ca3af' : 'linear-gradient(135deg, #10b981, #059669)',
                    color: '#fff',
                    fontSize: 13,
                    fontWeight: 700,
                    cursor: isSimulatingNav ? 'not-allowed' : 'pointer',
                    boxShadow: '0 2px 5px rgba(16, 185, 129, 0.25)',
                  }}
                >
                  {isSimulatingNav ? (
                    <Loader2 size={14} className="animate-spin" />
                  ) : (
                    <Play size={14} fill="#fff" />
                  )}
                  <span>{isSimulatingNav ? 'Saving…' : t('runSimulation', intakeLanguage)}</span>
                </button>

                <button
                  type="button"
                  onClick={() => updateGuided({ currentStep: 2 })}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: 5,
                    padding: '10px 14px',
                    borderRadius: 8,
                    border: '1px solid #d1d5db',
                    background: '#fff',
                    color: '#374151',
                    fontSize: 12.5,
                    fontWeight: 600,
                    cursor: 'pointer',
                  }}
                >
                  <Edit3 size={13} />
                  {t('editProcess', intakeLanguage)}
                </button>
              </div>

              {/* One-line hint */}
              <div style={{ fontSize: 11.5, color: '#4b5563', lineHeight: 1.4 }}>
                {t('runSimulationHint', intakeLanguage)}
              </div>

              {/* Small note if any step has an estimated value */}
              {summaryCounts.hasEstimated && (
                <div
                  style={{
                    fontSize: 11,
                    color: '#92400e',
                    background: '#fef3c7',
                    border: '1px solid #fde68a',
                    padding: '6px 9px',
                    borderRadius: 6,
                    display: 'flex',
                    alignItems: 'center',
                    gap: 6,
                    marginTop: 2,
                  }}
                >
                  <Info size={13} color="#b45309" />
                  <span>{t('estimatesNote', intakeLanguage)}</span>
                </div>
              )}
            </div>

            {/* Simulation Config Summary Grid */}
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
              {/* Busyness card */}
              <div
                style={{
                  background: '#fff',
                  border: '1px solid #e5e7eb',
                  borderRadius: 10,
                  padding: '10px 12px',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 3,
                }}
              >
                <span style={{ fontSize: 10.5, color: '#6b7280', textTransform: 'uppercase', fontWeight: 600 }}>
                  {t('rushHourPace', intakeLanguage)}
                </span>
                <span style={{ fontSize: 13, fontWeight: 700, color: '#111827', textTransform: 'capitalize' }}>
                  {t('busyness_' + (simulationReadyData?.simulationConfig?.busyness || 'steady'), intakeLanguage)}
                </span>
                <span style={{ fontSize: 10.5, color: '#7c3aed' }}>
                  {t('arrivalsPerHour', intakeLanguage, simulationReadyData?.simulationConfig?.customers_per_hour || 20)}
                </span>
              </div>

              {/* Goal card */}
              <div
                style={{
                  background: '#fff',
                  border: '1px solid #e5e7eb',
                  borderRadius: 10,
                  padding: '10px 12px',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 3,
                }}
              >
                <span style={{ fontSize: 10.5, color: '#6b7280', textTransform: 'uppercase', fontWeight: 600 }}>
                  {t('mainGoal', intakeLanguage)}
                </span>
                <span style={{ fontSize: 13, fontWeight: 700, color: '#111827', textTransform: 'capitalize' }}>
                  {simulationReadyData?.simulationConfig?.goal === 'cost'
                    ? t('goalReduceCosts', intakeLanguage)
                    : simulationReadyData?.simulationConfig?.goal === 'throughput'
                    ? t('goalThroughput', intakeLanguage)
                    : t('goalWaitTimes', intakeLanguage)}
                </span>
                <span style={{ fontSize: 10.5, color: '#059669' }}>
                  {t('optimizedForSpot', intakeLanguage)}
                </span>
              </div>
            </div>

            {/* Diagram thumbnail */}
            {(simulationReadyData?.layout || confirmedData?.layout) && (
              <div
                style={{
                  border: '1px solid #e5e7eb',
                  borderRadius: 10,
                  overflow: 'hidden',
                  background: '#fff',
                }}
              >
                <div
                  style={{
                    padding: '6px 10px',
                    background: '#f9fafb',
                    borderBottom: '1px solid #f3f4f6',
                    fontSize: 11,
                    fontWeight: 600,
                    color: '#6b7280',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                  }}
                >
                  <span>{t('patchedSimulationModel', intakeLanguage)}</span>
                  <span style={{ color: '#10b981', fontWeight: 700 }}>● {t('appliedToCanvas', intakeLanguage)}</span>
                </div>
                <DiagramPreview
                  key={`preview_step3_v${version}`}
                  nodes={(simulationReadyData?.layout || confirmedData?.layout)?.elements}
                  connections={(simulationReadyData?.layout || confirmedData?.layout)?.connections}
                  version={version}
                />
              </div>
            )}

            {/* ConfirmationCard (Module I5): lists assumptions (estimated items marked & editable), repairs, and blocks on validation errors */}
            <ConfirmationCard
              diagram={simulationReadyData?.patched || confirmedData?.rawDiagram || rawDiagram}
              assumptions={simulationReadyData?.assumptions || assumptions || []}
              repairs={simulationReadyData?.repairs || []}
              initialValidationErrors={simulationReadyData?.validationErrors || validationErrors || []}
              simulationConfig={simulationReadyData?.simulationConfig}
              lang={intakeLanguage}
              onWhatShouldChange={handleInlineCorrectionSubmit}
              onBackToQuestions={() => updateGuided({ currentStep: 2 })}
              onConfirm={(finalDiagram, finalRepairs) => {
                if (onConfirmApply) {
                  onConfirmApply(finalDiagram, finalRepairs);
                } else if (onApplyDiagram) {
                  const layout = layoutAiDiagram(finalDiagram);
                  onApplyDiagram(layout.elements, layout.connections, layout.resources);
                }
              }}
            />

            {/* Action buttons */}
            <div style={{ display: 'flex', gap: 8, marginTop: 4 }}>
              <button
                onClick={() => updateGuided({ currentStep: 2 })}
                style={{
                  flex: 1,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 6,
                  padding: '8px 0',
                  borderRadius: 8,
                  border: '1px solid #ddd6fe',
                  background: '#fff',
                  color: '#6d28d9',
                  fontSize: 12,
                  fontWeight: 600,
                  cursor: 'pointer',
                }}
              >
                <ArrowLeft size={13} /> {t('editAnswers', intakeLanguage)}
              </button>

              <button
                onClick={handleReset}
                style={{
                  flex: 1,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 6,
                  padding: '8px 0',
                  borderRadius: 8,
                  border: '1px solid #e5e7eb',
                  background: '#fafafa',
                  color: '#4b5563',
                  fontSize: 12,
                  fontWeight: 600,
                  cursor: 'pointer',
                }}
              >
                <RotateCcw size={13} /> {t('startOverBtn', intakeLanguage)}
              </button>
            </div>
          </div>
        )}
        </div>
      )}

      <style>{`
        @keyframes spin { from { transform: rotate(0deg); } to { transform: rotate(360deg); } }
      `}</style>
    </div>
  );
}
