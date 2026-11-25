//! Comprehensive unit and timing tests for `SimEngine` (`STYLE-TEST-001`, `REQ-SIM-001`–`011`, `COMP-001`–`010`).

use sim_core::{
    ComponentId, InputKind, LoadMode, LogicLevel, NetlistGeneration, NodeCount, NodeId,
    PokeOutcome, RawComponent, RawComponentParams, RawNetlist, RawPinBinding, SimEngine,
    StepClockOutcome, Tick, TickCount, ValidatedNetlist,
};

fn pin(node: u32) -> RawPinBinding {
    RawPinBinding {
        bit_width: 1,
        nodes: vec![node],
    }
}

fn comp(
    id: u64,
    type_id: &str,
    inputs: Vec<RawPinBinding>,
    outputs: Vec<RawPinBinding>,
    params: RawComponentParams,
) -> RawComponent {
    RawComponent {
        id,
        type_id: type_id.to_string(),
        inputs,
        outputs,
        params,
    }
}

fn switch_comp(id: u64, out_node: u32, default_state: u8) -> RawComponent {
    comp(
        id,
        "io_switch",
        vec![],
        vec![pin(out_node)],
        RawComponentParams {
            default_state: Some(default_state),
            half_period_ticks: None,
        },
    )
}

fn button_comp(id: u64, out_node: u32) -> RawComponent {
    comp(
        id,
        "io_button",
        vec![],
        vec![pin(out_node)],
        RawComponentParams::default(),
    )
}

fn clock_comp(id: u64, out_node: u32, half_period_ticks: u64) -> RawComponent {
    comp(
        id,
        "io_clock",
        vec![],
        vec![pin(out_node)],
        RawComponentParams {
            default_state: None,
            half_period_ticks: Some(half_period_ticks),
        },
    )
}

fn led_comp(id: u64, in_node: u32) -> RawComponent {
    comp(
        id,
        "io_led",
        vec![pin(in_node)],
        vec![],
        RawComponentParams::default(),
    )
}

fn gate1_comp(id: u64, type_id: &str, in_node: u32, out_node: u32) -> RawComponent {
    comp(
        id,
        type_id,
        vec![pin(in_node)],
        vec![pin(out_node)],
        RawComponentParams::default(),
    )
}

fn gate2_comp(id: u64, type_id: &str, a: u32, b: u32, out_node: u32) -> RawComponent {
    comp(
        id,
        type_id,
        vec![pin(a), pin(b)],
        vec![pin(out_node)],
        RawComponentParams::default(),
    )
}

fn build_netlist(
    gen: u32,
    node_count: u32,
    components: Vec<RawComponent>,
) -> Result<ValidatedNetlist, String> {
    ValidatedNetlist::try_from(RawNetlist {
        schema_version: 1,
        netlist_generation: gen,
        node_count,
        components,
    })
    .map_err(|err| err.to_string())
}

fn lvl(bit: u8) -> LogicLevel {
    if bit == 0 {
        LogicLevel::Low
    } else {
        LogicLevel::High
    }
}

#[test]
fn unloaded_engine_defaults_and_safe_no_ops() {
    let mut engine = SimEngine::default();
    assert_eq!(engine.current_tick(), Tick(0));
    assert_eq!(engine.node_count(), NodeCount(0));
    assert_eq!(engine.netlist_generation(), None);
    assert_eq!(engine.node_state(NodeId(0)), None);

    assert_eq!(
        engine.apply_input_poke(ComponentId(1), InputKind::ButtonSet, LogicLevel::High),
        PokeOutcome::Ignored
    );
    assert_eq!(
        engine.apply_input_poke(ComponentId(1), InputKind::SwitchSet, LogicLevel::High),
        PokeOutcome::Ignored
    );
    assert_eq!(
        engine.step_clock_edge(TickCount(10)),
        (StepClockOutcome::NoClocks, TickCount(0), Tick(0))
    );

    let mut buf = [1_u8, 1_u8, 1_u8];
    engine.copy_node_states_to(&mut buf);
    assert_eq!(buf, [0, 0, 0]);

    assert_eq!(engine.step_single_tick(), Tick(1));
    assert_eq!(engine.advance_ticks(TickCount(5)), Tick(6));
    assert_eq!(engine.reset(&[ComponentId(1)]), Tick(0));
    assert_eq!(engine.node_count(), NodeCount(0));
    assert_eq!(engine.netlist_generation(), None);
}

#[test]
fn comp_001_to_006_exhaustive_truth_tables_and_tick0_settling() -> Result<(), String> {
    // gate_not: 0 -> 1, 1 -> 0
    for a in [0_u8, 1_u8] {
        let net = build_netlist(
            1,
            2,
            vec![switch_comp(1, 0, a), gate1_comp(2, "gate_not", 0, 1)],
        )?;
        let mut engine = SimEngine::new();
        engine.load_netlist(net, LoadMode::ColdReset, &[]);

        // At Tick(0), switch output is live while gate output starts Low.
        assert_eq!(engine.current_tick(), Tick(0));
        assert_eq!(engine.node_state(NodeId(0)), Some(lvl(a)));
        assert_eq!(engine.node_state(NodeId(1)), Some(LogicLevel::Low));

        assert_eq!(engine.step_single_tick(), Tick(1));
        assert_eq!(engine.node_state(NodeId(1)), Some(lvl(a ^ 1)));
    }

    // 2-input gates: and, nand, or, nor, xor
    let gate_cases: [(&str, [u8; 4]); 5] = [
        ("gate_and", [0, 0, 0, 1]),
        ("gate_nand", [1, 1, 1, 0]),
        ("gate_or", [0, 1, 1, 1]),
        ("gate_nor", [1, 0, 0, 0]),
        ("gate_xor", [0, 1, 1, 0]),
    ];

    for (type_id, expected_table) in gate_cases {
        for a in [0_u8, 1_u8] {
            for b in [0_u8, 1_u8] {
                let idx = usize::from(a) * 2 + usize::from(b);
                let expected = expected_table
                    .get(idx)
                    .copied()
                    .ok_or_else(|| "table index out of bounds".to_string())?;
                let net = build_netlist(
                    1,
                    3,
                    vec![
                        switch_comp(1, 0, a),
                        switch_comp(2, 1, b),
                        gate2_comp(3, type_id, 0, 1, 2),
                    ],
                )?;
                let mut engine = SimEngine::new();
                engine.load_netlist(net, LoadMode::ColdReset, &[]);
                assert_eq!(engine.node_state(NodeId(2)), Some(LogicLevel::Low));

                assert_eq!(engine.step_single_tick(), Tick(1));
                assert_eq!(
                    engine.node_state(NodeId(2)),
                    Some(lvl(expected)),
                    "{type_id}({a}, {b}) expected {expected}"
                );
            }
        }
    }
    Ok(())
}

#[test]
fn undriven_nodes_default_low_and_shared_input_fanout_deduplicated() -> Result<(), String> {
    // Nodes 0, 1 are undriven; gates read them as Low.
    // Also test a gate with a == b (same node wired to both inputs).
    let net = build_netlist(
        1,
        10,
        vec![
            gate1_comp(1, "gate_not", 0, 2),
            gate2_comp(2, "gate_and", 0, 1, 3),
            gate2_comp(3, "gate_nand", 0, 1, 4),
            gate2_comp(4, "gate_or", 0, 1, 5),
            gate2_comp(5, "gate_nor", 0, 1, 6),
            gate2_comp(6, "gate_xor", 0, 1, 7),
            switch_comp(7, 8, 0),
            gate2_comp(8, "gate_and", 8, 8, 9),
        ],
    )?;
    let mut engine = SimEngine::new();
    engine.load_netlist(net, LoadMode::ColdReset, &[]);
    assert_eq!(engine.node_state(NodeId(0)), Some(LogicLevel::Low));
    assert_eq!(engine.node_state(NodeId(1)), Some(LogicLevel::Low));
    assert_eq!(engine.node_state(NodeId(10)), None);

    assert_eq!(engine.step_single_tick(), Tick(1));
    assert_eq!(engine.node_state(NodeId(2)), Some(LogicLevel::High));
    assert_eq!(engine.node_state(NodeId(3)), Some(LogicLevel::Low));
    assert_eq!(engine.node_state(NodeId(4)), Some(LogicLevel::High));
    assert_eq!(engine.node_state(NodeId(5)), Some(LogicLevel::Low));
    assert_eq!(engine.node_state(NodeId(6)), Some(LogicLevel::High));
    assert_eq!(engine.node_state(NodeId(7)), Some(LogicLevel::Low));
    assert_eq!(engine.node_state(NodeId(9)), Some(LogicLevel::Low));

    assert_eq!(
        engine.apply_input_poke(ComponentId(7), InputKind::SwitchSet, LogicLevel::High),
        PokeOutcome::Applied
    );
    assert_eq!(engine.step_single_tick(), Tick(2));
    assert_eq!(engine.node_state(NodeId(9)), Some(LogicLevel::High));
    Ok(())
}

#[test]
fn multi_level_combinational_chain_ripples_one_tick_per_gate() -> Result<(), String> {
    // sw(1)->n0 -> NOT->n2, sw(1)->n1
    // AND(n2, n1)->n3, XOR(n3, n1)->n4, OR(n4, n2)->n5
    // At Tick(0): n0=1, n1=1, all gates=0.
    // Tick(1): NOT=0 (already 0), AND=0, XOR=1 (0^1=1), OR=0.
    // Wait: let's make sw0(0)->n0, sw1(1)->n1 so every stage flips cleanly!
    // Tick(0): n0=0, n1=1, n2=0, n3=0, n4=0, n5=0
    // Tick(1): NOT(0)->n2=1, XOR(n3=0, n1=1)->n4=1
    // Better: pure linear chain starting with sw(0)->n0:
    // n0 -> NOT -> n2 -> AND(n2, n1=1) -> n3 -> XOR(n3, n0=0) -> n4 -> OR(n4, n0=0) -> n5
    // Tick(0): n0=0, n1=1, n2=0, n3=0, n4=0, n5=0
    // Tick(1): n2=1 (n3=0, n4=0, n5=0)
    // Tick(2): n3=1 (n4=0, n5=0)
    // Tick(3): n4=1 (n5=0)
    // Tick(4): n5=1
    let net = build_netlist(
        1,
        6,
        vec![
            switch_comp(1, 0, 0),
            switch_comp(2, 1, 1),
            gate1_comp(3, "gate_not", 0, 2),
            gate2_comp(4, "gate_and", 2, 1, 3),
            gate2_comp(5, "gate_xor", 3, 0, 4),
            gate2_comp(6, "gate_or", 4, 0, 5),
        ],
    )?;
    let mut engine = SimEngine::new();
    engine.load_netlist(net, LoadMode::ColdReset, &[]);

    assert_eq!(engine.node_state(NodeId(2)), Some(LogicLevel::Low));
    assert_eq!(engine.node_state(NodeId(3)), Some(LogicLevel::Low));
    assert_eq!(engine.node_state(NodeId(4)), Some(LogicLevel::Low));
    assert_eq!(engine.node_state(NodeId(5)), Some(LogicLevel::Low));

    assert_eq!(engine.step_single_tick(), Tick(1));
    assert_eq!(engine.node_state(NodeId(2)), Some(LogicLevel::High));
    assert_eq!(engine.node_state(NodeId(3)), Some(LogicLevel::Low));
    assert_eq!(engine.node_state(NodeId(4)), Some(LogicLevel::Low));
    assert_eq!(engine.node_state(NodeId(5)), Some(LogicLevel::Low));

    assert_eq!(engine.step_single_tick(), Tick(2));
    assert_eq!(engine.node_state(NodeId(3)), Some(LogicLevel::High));
    assert_eq!(engine.node_state(NodeId(4)), Some(LogicLevel::Low));
    assert_eq!(engine.node_state(NodeId(5)), Some(LogicLevel::Low));

    assert_eq!(engine.step_single_tick(), Tick(3));
    assert_eq!(engine.node_state(NodeId(4)), Some(LogicLevel::High));
    assert_eq!(engine.node_state(NodeId(5)), Some(LogicLevel::Low));

    assert_eq!(engine.step_single_tick(), Tick(4));
    assert_eq!(engine.node_state(NodeId(5)), Some(LogicLevel::High));
    Ok(())
}

#[test]
fn io_button_held_on_reset_and_zero_delay_pokes() -> Result<(), String> {
    let net = build_netlist(
        1,
        5,
        vec![
            button_comp(10, 0),
            button_comp(11, 1),
            switch_comp(12, 2, 0),
            gate1_comp(13, "gate_not", 0, 3),
            led_comp(14, 3),
        ],
    )?;
    let mut engine = SimEngine::new();
    // Includes unknown ID (999) and non-button ID (12) which must be ignored safely.
    engine.load_netlist(
        net,
        LoadMode::ColdReset,
        &[ComponentId(10), ComponentId(999), ComponentId(12)],
    );
    assert_eq!(engine.node_state(NodeId(0)), Some(LogicLevel::High));
    assert_eq!(engine.node_state(NodeId(1)), Some(LogicLevel::Low));
    assert_eq!(engine.node_state(NodeId(2)), Some(LogicLevel::Low));
    assert_eq!(engine.node_state(NodeId(3)), Some(LogicLevel::Low));

    assert_eq!(engine.step_single_tick(), Tick(1));
    // NOT(btn10=1) -> 0
    assert_eq!(engine.node_state(NodeId(3)), Some(LogicLevel::Low));

    // Release btn10 at 0 delay (tick stays 1).
    assert_eq!(
        engine.apply_input_poke(ComponentId(10), InputKind::ButtonSet, LogicLevel::Low),
        PokeOutcome::Applied
    );
    assert_eq!(engine.current_tick(), Tick(1));
    assert_eq!(engine.node_state(NodeId(0)), Some(LogicLevel::Low));
    assert_eq!(engine.node_state(NodeId(3)), Some(LogicLevel::Low));

    assert_eq!(engine.step_single_tick(), Tick(2));
    assert_eq!(engine.node_state(NodeId(3)), Some(LogicLevel::High));
    Ok(())
}

#[test]
fn io_clock_half_period_one_and_five_with_downstream_not_and_led() -> Result<(), String> {
    // Half-period 1 clock: 0,1,0,1,...
    let net1 = build_netlist(1, 1, vec![clock_comp(1, 0, 1)])?;
    let mut eng1 = SimEngine::new();
    eng1.load_netlist(net1, LoadMode::ColdReset, &[]);
    let mut observed = Vec::new();
    for _ in 0..6 {
        observed.push(eng1.node_state(NodeId(0)));
        eng1.step_single_tick();
    }
    assert_eq!(
        observed,
        vec![
            Some(LogicLevel::Low),
            Some(LogicLevel::High),
            Some(LogicLevel::Low),
            Some(LogicLevel::High),
            Some(LogicLevel::Low),
            Some(LogicLevel::High),
        ]
    );

    // Half-period 5 clock driving gate_not -> io_led
    let net5 = build_netlist(
        1,
        2,
        vec![
            clock_comp(1, 0, 5),
            gate1_comp(2, "gate_not", 0, 1),
            led_comp(3, 1),
        ],
    )?;
    let mut eng5 = SimEngine::new();
    eng5.load_netlist(net5, LoadMode::ColdReset, &[]);
    assert_eq!(eng5.step_single_tick(), Tick(1));
    assert_eq!(eng5.node_state(NodeId(1)), Some(LogicLevel::High));

    eng5.advance_ticks(TickCount(3));
    assert_eq!(eng5.current_tick(), Tick(4));
    assert_eq!(eng5.node_state(NodeId(0)), Some(LogicLevel::Low));
    assert_eq!(eng5.node_state(NodeId(1)), Some(LogicLevel::High));

    assert_eq!(eng5.step_single_tick(), Tick(5));
    assert_eq!(eng5.node_state(NodeId(0)), Some(LogicLevel::High));
    assert_eq!(eng5.node_state(NodeId(1)), Some(LogicLevel::High));

    assert_eq!(eng5.step_single_tick(), Tick(6));
    assert_eq!(eng5.node_state(NodeId(0)), Some(LogicLevel::High));
    assert_eq!(eng5.node_state(NodeId(1)), Some(LogicLevel::Low));

    eng5.advance_ticks(TickCount(4));
    assert_eq!(eng5.current_tick(), Tick(10));
    assert_eq!(eng5.node_state(NodeId(0)), Some(LogicLevel::Low));
    Ok(())
}

#[test]
fn async_feedback_one_gate_not_self_loop_and_three_gate_rings() -> Result<(), String> {
    // 1-gate NOT self-loop: 0 -> 1 -> 0 -> 1 ...
    let net_self = build_netlist(1, 1, vec![gate1_comp(1, "gate_not", 0, 0)])?;
    let mut eng_self = SimEngine::new();
    eng_self.load_netlist(net_self, LoadMode::ColdReset, &[]);
    for expected_tick in 0..=10_u64 {
        let expected_lvl = if expected_tick % 2 == 0 {
            LogicLevel::Low
        } else {
            LogicLevel::High
        };
        assert_eq!(eng_self.current_tick(), Tick(expected_tick));
        assert_eq!(eng_self.node_state(NodeId(0)), Some(expected_lvl));
        eng_self.step_single_tick();
    }

    // Symmetric 3-gate NOT ring: (0,0,0) <-> (1,1,1)
    let net_sym = build_netlist(
        1,
        3,
        vec![
            gate1_comp(1, "gate_not", 2, 0),
            gate1_comp(2, "gate_not", 0, 1),
            gate1_comp(3, "gate_not", 1, 2),
        ],
    )?;
    let mut eng_sym = SimEngine::new();
    eng_sym.load_netlist(net_sym, LoadMode::ColdReset, &[]);
    assert_eq!(eng_sym.step_single_tick(), Tick(1));
    assert_eq!(
        [
            eng_sym.node_state(NodeId(0)),
            eng_sym.node_state(NodeId(1)),
            eng_sym.node_state(NodeId(2)),
        ],
        [Some(LogicLevel::High); 3]
    );
    assert_eq!(eng_sym.step_single_tick(), Tick(2));
    assert_eq!(
        [
            eng_sym.node_state(NodeId(0)),
            eng_sym.node_state(NodeId(1)),
            eng_sym.node_state(NodeId(2)),
        ],
        [Some(LogicLevel::Low); 3]
    );

    // Symmetry-broken 6-tick travelling-wave ring: sw(0)->n0, NAND(n0,n3)->n1, NOT(n1)->n2, NOT(n2)->n3
    let net_wave = build_netlist(
        1,
        4,
        vec![
            switch_comp(1, 0, 0),
            gate2_comp(2, "gate_nand", 0, 3, 1),
            gate1_comp(3, "gate_not", 1, 2),
            gate1_comp(4, "gate_not", 2, 3),
        ],
    )?;
    let mut eng_wave = SimEngine::new();
    eng_wave.load_netlist(net_wave, LoadMode::ColdReset, &[]);
    eng_wave.advance_ticks(TickCount(3));
    assert_eq!(eng_wave.node_state(NodeId(1)), Some(LogicLevel::High));
    assert_eq!(eng_wave.node_state(NodeId(2)), Some(LogicLevel::Low));
    assert_eq!(eng_wave.node_state(NodeId(3)), Some(LogicLevel::High));

    assert_eq!(
        eng_wave.apply_input_poke(ComponentId(1), InputKind::SwitchSet, LogicLevel::High),
        PokeOutcome::Applied
    );
    let mut trace = Vec::new();
    for _ in 0..6 {
        eng_wave.step_single_tick();
        trace.push((
            eng_wave.node_state(NodeId(1)),
            eng_wave.node_state(NodeId(2)),
            eng_wave.node_state(NodeId(3)),
        ));
    }
    assert_eq!(
        trace,
        vec![
            (
                Some(LogicLevel::Low),
                Some(LogicLevel::Low),
                Some(LogicLevel::High)
            ),
            (
                Some(LogicLevel::Low),
                Some(LogicLevel::High),
                Some(LogicLevel::High)
            ),
            (
                Some(LogicLevel::Low),
                Some(LogicLevel::High),
                Some(LogicLevel::Low)
            ),
            (
                Some(LogicLevel::High),
                Some(LogicLevel::High),
                Some(LogicLevel::Low)
            ),
            (
                Some(LogicLevel::High),
                Some(LogicLevel::Low),
                Some(LogicLevel::Low)
            ),
            (
                Some(LogicLevel::High),
                Some(LogicLevel::Low),
                Some(LogicLevel::High)
            ),
        ]
    );
    Ok(())
}

#[test]
fn cross_coupled_nand_and_nor_sr_latches_set_hold_reset() -> Result<(), String> {
    // Active-low NAND SR latch: S_n(1)->n0, R_n(2)->n1, Q=nand(n0,n3)->n2, Q_n=nand(n1,n2)->n3
    let nand_latch = build_netlist(
        1,
        4,
        vec![
            switch_comp(1, 0, 1),
            switch_comp(2, 1, 1),
            gate2_comp(3, "gate_nand", 0, 3, 2),
            gate2_comp(4, "gate_nand", 1, 2, 3),
        ],
    )?;
    let mut eng = SimEngine::new();
    eng.load_netlist(nand_latch, LoadMode::ColdReset, &[]);
    eng.step_single_tick(); // (1,1)
    assert_eq!(eng.node_state(NodeId(2)), Some(LogicLevel::High));
    assert_eq!(eng.node_state(NodeId(3)), Some(LogicLevel::High));

    // Set pulse: S_n = 0 -> step -> S_n = 1 -> settle
    assert_eq!(
        eng.apply_input_poke(ComponentId(1), InputKind::SwitchSet, LogicLevel::Low),
        PokeOutcome::Applied
    );
    eng.step_single_tick();
    assert_eq!(
        eng.apply_input_poke(ComponentId(1), InputKind::SwitchSet, LogicLevel::High),
        PokeOutcome::Applied
    );
    eng.advance_ticks(TickCount(5));
    assert_eq!(eng.node_state(NodeId(2)), Some(LogicLevel::High));
    assert_eq!(eng.node_state(NodeId(3)), Some(LogicLevel::Low));

    // Reset pulse: R_n = 0 -> step -> step -> R_n = 1 -> settle
    assert_eq!(
        eng.apply_input_poke(ComponentId(2), InputKind::SwitchSet, LogicLevel::Low),
        PokeOutcome::Applied
    );
    eng.advance_ticks(TickCount(2));
    assert_eq!(
        eng.apply_input_poke(ComponentId(2), InputKind::SwitchSet, LogicLevel::High),
        PokeOutcome::Applied
    );
    eng.advance_ticks(TickCount(5));
    assert_eq!(eng.node_state(NodeId(2)), Some(LogicLevel::Low));
    assert_eq!(eng.node_state(NodeId(3)), Some(LogicLevel::High));

    // Active-high NOR SR latch: R(1)->n0, S(2)->n1, Q=nor(n0,n3)->n2, Q_n=nor(n1,n2)->n3
    let nor_latch = build_netlist(
        1,
        4,
        vec![
            switch_comp(1, 0, 0),
            switch_comp(2, 1, 1),
            gate2_comp(3, "gate_nor", 0, 3, 2),
            gate2_comp(4, "gate_nor", 1, 2, 3),
        ],
    )?;
    eng.load_netlist(nor_latch, LoadMode::ColdReset, &[]);
    eng.step_single_tick();
    assert_eq!(eng.node_state(NodeId(2)), Some(LogicLevel::High));
    assert_eq!(eng.node_state(NodeId(3)), Some(LogicLevel::Low));

    // Release S=0 -> holds Q=1, Q_n=0
    assert_eq!(
        eng.apply_input_poke(ComponentId(2), InputKind::SwitchSet, LogicLevel::Low),
        PokeOutcome::Applied
    );
    eng.advance_ticks(TickCount(4));
    assert_eq!(eng.node_state(NodeId(2)), Some(LogicLevel::High));
    assert_eq!(eng.node_state(NodeId(3)), Some(LogicLevel::Low));

    // Pulse R=1 -> step 2 -> R=0 -> holds Q=0, Q_n=1
    assert_eq!(
        eng.apply_input_poke(ComponentId(1), InputKind::SwitchSet, LogicLevel::High),
        PokeOutcome::Applied
    );
    eng.advance_ticks(TickCount(2));
    assert_eq!(
        eng.apply_input_poke(ComponentId(1), InputKind::SwitchSet, LogicLevel::Low),
        PokeOutcome::Applied
    );
    eng.advance_ticks(TickCount(4));
    assert_eq!(eng.node_state(NodeId(2)), Some(LogicLevel::Low));
    assert_eq!(eng.node_state(NodeId(3)), Some(LogicLevel::High));
    Ok(())
}

#[test]
fn poke_edge_cases_mismatch_same_level_switch_actuation_and_double_poke() -> Result<(), String> {
    let net = build_netlist(
        1,
        5,
        vec![
            switch_comp(1, 0, 0),
            button_comp(2, 1),
            clock_comp(3, 2, 5),
            gate1_comp(4, "gate_not", 0, 3),
            led_comp(5, 3),
        ],
    )?;
    let mut engine = SimEngine::new();
    engine.load_netlist(net.clone(), LoadMode::ColdReset, &[]);
    engine.step_single_tick(); // gate_not settles High at Tick(1)
    assert_eq!(engine.node_state(NodeId(3)), Some(LogicLevel::High));

    // Mismatches and unknown IDs must be Ignored with zero mutation.
    assert_eq!(
        engine.apply_input_poke(ComponentId(99), InputKind::SwitchSet, LogicLevel::High),
        PokeOutcome::Ignored
    );
    assert_eq!(
        engine.apply_input_poke(ComponentId(1), InputKind::ButtonSet, LogicLevel::High),
        PokeOutcome::Ignored
    );
    assert_eq!(
        engine.apply_input_poke(ComponentId(2), InputKind::SwitchSet, LogicLevel::High),
        PokeOutcome::Ignored
    );
    assert_eq!(
        engine.apply_input_poke(ComponentId(3), InputKind::SwitchSet, LogicLevel::High),
        PokeOutcome::Ignored
    );
    assert_eq!(
        engine.apply_input_poke(ComponentId(4), InputKind::ButtonSet, LogicLevel::High),
        PokeOutcome::Ignored
    );
    assert_eq!(
        engine.apply_input_poke(ComponentId(5), InputKind::ButtonSet, LogicLevel::High),
        PokeOutcome::Ignored
    );

    // Same-tick double poke 0 -> 1 -> 0 while paused leaves gate_not at High on next tick.
    assert_eq!(
        engine.apply_input_poke(ComponentId(1), InputKind::SwitchSet, LogicLevel::High),
        PokeOutcome::Applied
    );
    assert_eq!(
        engine.apply_input_poke(ComponentId(1), InputKind::SwitchSet, LogicLevel::Low),
        PokeOutcome::Applied
    );
    assert_eq!(engine.step_single_tick(), Tick(2));
    assert_eq!(engine.node_state(NodeId(3)), Some(LogicLevel::High));

    // Fresh reset at Tick(0): same-level SwitchSet(0) on default_state=0 switch
    // sets has_been_actuated = true unconditionally without enqueueing fanout!
    engine.reset(&[]);
    engine.step_single_tick(); // settle gate_not to High at Tick(1)
    engine.reset(&[]); // back to Tick(0)
                       // Poke switch 1 with Low (same as default_state=0), after settling gate_not at Tick(1) -> wait:
                       // At Tick(0), gate_not is in current_queue; let's test same-level switch actuation at Tick(0) before PreserveState!
    assert_eq!(
        engine.apply_input_poke(ComponentId(1), InputKind::SwitchSet, LogicLevel::Low),
        PokeOutcome::Applied
    );
    // Hot-reload switch default_state from 0 -> 1 at Tick(0): because has_been_actuated == true, output stays Low!
    let net_edited = build_netlist(
        2,
        5,
        vec![
            switch_comp(1, 0, 1),
            button_comp(2, 1),
            clock_comp(3, 2, 5),
            gate1_comp(4, "gate_not", 0, 3),
            led_comp(5, 3),
        ],
    )?;
    engine.load_netlist(net_edited, LoadMode::PreserveState, &[]);
    assert_eq!(engine.node_state(NodeId(0)), Some(LogicLevel::Low));

    // Verify same-level SwitchSet(0) on quiescent circuit with clock does NOT block step_clock_edge(0) fast-forward.
    let net_quiescent = build_netlist(
        3,
        3,
        vec![
            switch_comp(1, 0, 0),
            gate2_comp(2, "gate_and", 0, 0, 1),
            clock_comp(3, 2, 10),
        ],
    )?;
    engine.load_netlist(net_quiescent, LoadMode::ColdReset, &[]);
    assert_eq!(
        engine.apply_input_poke(ComponentId(1), InputKind::SwitchSet, LogicLevel::Low),
        PokeOutcome::Applied
    );
    assert_eq!(
        engine.step_clock_edge(TickCount(0)),
        (StepClockOutcome::ClockEdgeReached, TickCount(10), Tick(10))
    );
    Ok(())
}

#[test]
fn preserve_state_hot_reload_sr_latch_renumbering_switches_clocks_and_type_swaps(
) -> Result<(), String> {
    // Latch + switch + button + clock -> renumber nodes & mutate parameters.
    let net1 = build_netlist(
        1,
        7,
        vec![
            switch_comp(1, 0, 0), // R=0
            switch_comp(2, 1, 1), // S=1
            gate2_comp(3, "gate_nor", 0, 3, 2),
            gate2_comp(4, "gate_nor", 1, 2, 3),
            button_comp(5, 4),
            clock_comp(6, 5, 100),
            switch_comp(7, 6, 0),
        ],
    )?;
    let mut eng = SimEngine::new();
    eng.load_netlist(net1, LoadMode::ColdReset, &[ComponentId(5)]);
    // At Tick(0), button 5 is High, switch 7 is Low.
    // Hot-reload at Tick(0): unactuated switch 7 default_state 0 -> 1 updates output to High.
    let net1_edit_t0 = build_netlist(
        2,
        7,
        vec![
            switch_comp(1, 0, 0),
            switch_comp(2, 1, 1),
            gate2_comp(3, "gate_nor", 0, 3, 2),
            gate2_comp(4, "gate_nor", 1, 2, 3),
            button_comp(5, 4),
            clock_comp(6, 5, 100),
            switch_comp(7, 6, 1),
        ],
    )?;
    eng.load_netlist(net1_edit_t0, LoadMode::PreserveState, &[]);
    assert_eq!(eng.current_tick(), Tick(0));
    assert_eq!(eng.node_state(NodeId(4)), Some(LogicLevel::High)); // held_buttons ignored on PreserveState
    assert_eq!(eng.node_state(NodeId(6)), Some(LogicLevel::High));

    // Settle latch to Q=1, Q_n=0, release S=0, advance to Tick(40) (clock remaining = 60).
    eng.step_single_tick();
    eng.apply_input_poke(ComponentId(2), InputKind::SwitchSet, LogicLevel::Low);
    eng.advance_ticks(TickCount(39));
    assert_eq!(eng.current_tick(), Tick(40));
    assert_eq!(eng.node_state(NodeId(2)), Some(LogicLevel::High));
    assert_eq!(eng.node_state(NodeId(3)), Some(LogicLevel::Low));

    // Hot-reload with:
    // - Completely permuted NodeIds for latch (Q->5, Q_n->4, R->3, S->2)
    // - Unactuated switch 7 changed default_state 1 -> 0 at Tick(40) -> keeps High because current_tick != 0!
    // - Clock 6 half_period shortened 100 -> 5 (clamps remaining 60 -> 5)
    // - ComponentId(5) changed from io_button to io_clock(half_period=20) -> fresh Low state!
    // - New gate_not (id 8) added reading node 0 -> schedules Tick(41)
    let net2 = build_netlist(
        3,
        8,
        vec![
            switch_comp(1, 3, 0),
            switch_comp(2, 2, 0),
            gate2_comp(3, "gate_nor", 3, 4, 5),
            gate2_comp(4, "gate_nor", 2, 5, 4),
            clock_comp(5, 0, 20),
            clock_comp(6, 1, 5),
            switch_comp(7, 6, 0),
            gate1_comp(8, "gate_not", 0, 7),
        ],
    )?;
    eng.load_netlist(net2, LoadMode::PreserveState, &[ComponentId(5)]);
    assert_eq!(eng.current_tick(), Tick(40));
    assert_eq!(eng.netlist_generation(), NetlistGeneration::new(3));
    assert_eq!(eng.node_count(), NodeCount(8));
    assert_eq!(eng.node_state(NodeId(5)), Some(LogicLevel::High)); // Q preserved
    assert_eq!(eng.node_state(NodeId(4)), Some(LogicLevel::Low)); // Q_n preserved
    assert_eq!(eng.node_state(NodeId(6)), Some(LogicLevel::High)); // switch 7 kept High at Tick(40)
    assert_eq!(eng.node_state(NodeId(0)), Some(LogicLevel::Low)); // comp 5 type changed -> fresh clock Low

    // Tick(41): new gate_not transitions Low -> High, latch stays quiescent.
    assert_eq!(eng.step_single_tick(), Tick(41));
    assert_eq!(eng.node_state(NodeId(7)), Some(LogicLevel::High));
    assert_eq!(eng.node_state(NodeId(5)), Some(LogicLevel::High));
    assert_eq!(eng.node_state(NodeId(4)), Some(LogicLevel::Low));

    // Clock 6 had remaining clamped to 5 at Tick(40) -> 4 ticks left at Tick(41) -> toggles at Tick(45).
    let (outcome, advanced, tick) = eng.step_clock_edge(TickCount(0));
    assert_eq!(outcome, StepClockOutcome::ClockEdgeReached);
    assert_eq!(advanced, TickCount(4));
    assert_eq!(tick, Tick(45));
    assert_eq!(eng.node_state(NodeId(1)), Some(LogicLevel::High));

    // Lengthen clock 6 half_period 5 -> 100 while preserving remaining (= 5)
    let net3 = build_netlist(4, 2, vec![clock_comp(6, 0, 100)])?;
    eng.load_netlist(net3, LoadMode::PreserveState, &[]);
    assert_eq!(eng.node_state(NodeId(0)), Some(LogicLevel::High));
    let (outcome2, adv2, tick2) = eng.step_clock_edge(TickCount(0));
    assert_eq!(outcome2, StepClockOutcome::ClockEdgeReached);
    assert_eq!(adv2, TickCount(5));
    assert_eq!(tick2, Tick(50));
    assert_eq!(eng.node_state(NodeId(0)), Some(LogicLevel::Low));

    // Verify reset restores updated default_state (0) on switch 7 if reloaded & reset.
    let net4 = build_netlist(5, 1, vec![switch_comp(7, 0, 0)])?;
    eng.load_netlist(net4, LoadMode::PreserveState, &[]);
    assert_eq!(eng.reset(&[]), Tick(0));
    assert_eq!(eng.node_state(NodeId(0)), Some(LogicLevel::Low));
    Ok(())
}

#[test]
fn fast_forward_step_clock_edge_budgets_and_copy_node_states() -> Result<(), String> {
    // 1. advance_ticks(0) no-op and O(1) u64::MAX fast-forward on clockless circuit.
    let net_quiescent = build_netlist(
        1,
        2,
        vec![switch_comp(1, 0, 1), gate2_comp(2, "gate_and", 0, 0, 1)],
    )?;
    let mut eng = SimEngine::new();
    eng.load_netlist(net_quiescent, LoadMode::ColdReset, &[]);
    assert_eq!(eng.advance_ticks(TickCount(0)), Tick(0));
    assert_eq!(eng.step_single_tick(), Tick(1)); // gate_and settles High
    assert_eq!(eng.node_state(NodeId(1)), Some(LogicLevel::High));
    assert_eq!(eng.advance_ticks(TickCount(u64::MAX)), Tick(u64::MAX));
    assert_eq!(eng.step_single_tick(), Tick(u64::MAX));

    // copy_node_states_to with exact, shorter, and longer buffers.
    let mut exact = [0_u8; 2];
    eng.copy_node_states_to(&mut exact);
    assert_eq!(exact, [1, 1]);

    let mut shorter = [0_u8; 1];
    eng.copy_node_states_to(&mut shorter);
    assert_eq!(shorter, [1]);

    let mut longer = [9_u8; 5];
    eng.copy_node_states_to(&mut longer);
    assert_eq!(longer, [1, 1, 0, 0, 0]);

    // 2. O(1) fast-forward on huge half_period clock (1_000_000_000).
    let net_huge_clk = build_netlist(1, 1, vec![clock_comp(1, 0, 1_000_000_000)])?;
    eng.load_netlist(net_huge_clk, LoadMode::ColdReset, &[]);
    assert_eq!(
        eng.advance_ticks(TickCount(1_000_000_000)),
        Tick(1_000_000_000)
    );
    assert_eq!(eng.node_state(NodeId(0)), Some(LogicLevel::High));

    // 3. Multi-clock ordering (6 and 10 -> edges at 6, 10, 12, 18, 20).
    let net_multi = build_netlist(1, 2, vec![clock_comp(1, 0, 6), clock_comp(2, 1, 10)])?;
    eng.load_netlist(net_multi, LoadMode::ColdReset, &[]);
    let mut edge_ticks = Vec::new();
    for _ in 0..5 {
        let (outcome, _adv, tick) = eng.step_clock_edge(TickCount(0));
        assert_eq!(outcome, StepClockOutcome::ClockEdgeReached);
        edge_ticks.push(tick.0);
    }
    assert_eq!(edge_ticks, vec![6, 10, 12, 18, 20]);

    // 4. Multi-input gate_xor driven by two equal-period clocks (zero glitch at edge).
    let net_xor_clks = build_netlist(
        1,
        3,
        vec![
            clock_comp(1, 0, 2),
            clock_comp(2, 1, 2),
            gate2_comp(3, "gate_xor", 0, 1, 2),
        ],
    )?;
    eng.load_netlist(net_xor_clks, LoadMode::ColdReset, &[]);
    for _ in 0..6 {
        eng.step_single_tick();
        assert_eq!(eng.node_state(NodeId(2)), Some(LogicLevel::Low));
    }

    // 5. step_clock_edge NoClocks (even with budget=0 & active oscillator) & BudgetExhausted.
    let net_osc_no_clk = build_netlist(1, 1, vec![gate1_comp(1, "gate_not", 0, 0)])?;
    eng.load_netlist(net_osc_no_clk, LoadMode::ColdReset, &[]);
    assert_eq!(
        eng.step_clock_edge(TickCount(0)),
        (StepClockOutcome::NoClocks, TickCount(0), Tick(0))
    );

    let net_osc_with_clk = build_netlist(
        1,
        2,
        vec![gate1_comp(1, "gate_not", 0, 0), clock_comp(2, 1, 100)],
    )?;
    eng.load_netlist(net_osc_with_clk, LoadMode::ColdReset, &[]);
    assert_eq!(
        eng.step_clock_edge(TickCount(0)),
        (StepClockOutcome::BudgetExhausted, TickCount(0), Tick(0))
    );
    assert_eq!(
        eng.step_clock_edge(TickCount(10)),
        (StepClockOutcome::BudgetExhausted, TickCount(10), Tick(10))
    );

    // 6. Combinational chain of depth 5 settles within budget=5 before distant clock edge.
    let net_chain = build_netlist(
        1,
        7,
        vec![
            switch_comp(1, 0, 0),
            gate1_comp(2, "gate_not", 0, 1),
            gate1_comp(3, "gate_not", 1, 2),
            gate1_comp(4, "gate_not", 2, 3),
            gate1_comp(5, "gate_not", 3, 4),
            gate1_comp(6, "gate_not", 4, 5),
            clock_comp(7, 6, 50),
        ],
    )?;
    eng.load_netlist(net_chain, LoadMode::ColdReset, &[]);
    assert_eq!(
        eng.step_clock_edge(TickCount(5)),
        (StepClockOutcome::ClockEdgeReached, TickCount(50), Tick(50))
    );
    assert_eq!(eng.node_state(NodeId(6)), Some(LogicLevel::High));
    assert_eq!(eng.node_state(NodeId(5)), Some(LogicLevel::High));
    Ok(())
}

#[test]
fn idle_queue_masked_fanout_and_preserve_state_step_clock_edge_invariance() -> Result<(), String> {
    // 1. Exact `[StepSingleTick], [], [StepClockEdge(0)]` trace:
    //    io_clock(half_period=2) -> n0, gate_not(n0 -> n1), gate_and(n1, n0 -> n2).
    //    At Tick(1), gate_not transitions Low -> High and enqueues gate_and, whose
    //    eval(1, 0) == Low == current_output (masked no-op in current_queue).
    let net_hp2 = build_netlist(
        1,
        3,
        vec![
            clock_comp(1, 0, 2),
            gate1_comp(2, "gate_not", 0, 1),
            gate2_comp(3, "gate_and", 1, 0, 2),
        ],
    )?;
    let mut untouched = SimEngine::new();
    untouched.load_netlist(net_hp2.clone(), LoadMode::ColdReset, &[]);
    assert_eq!(untouched.step_single_tick(), Tick(1));

    let mut reloaded = untouched.clone();
    reloaded.load_netlist(net_hp2, LoadMode::PreserveState, &[]);

    assert_eq!(
        untouched.step_clock_edge(TickCount(0)),
        (StepClockOutcome::ClockEdgeReached, TickCount(1), Tick(2))
    );
    assert_eq!(
        reloaded.step_clock_edge(TickCount(0)),
        (StepClockOutcome::ClockEdgeReached, TickCount(1), Tick(2))
    );
    assert_eq!(untouched.node_state(NodeId(0)), Some(LogicLevel::High));
    assert_eq!(untouched.node_state(NodeId(1)), Some(LogicLevel::High));
    assert_eq!(untouched.node_state(NodeId(2)), Some(LogicLevel::Low));
    assert_eq!(
        reloaded.node_state(NodeId(0)),
        untouched.node_state(NodeId(0))
    );
    assert_eq!(
        reloaded.node_state(NodeId(1)),
        untouched.node_state(NodeId(1))
    );
    assert_eq!(
        reloaded.node_state(NodeId(2)),
        untouched.node_state(NodeId(2))
    );

    // 2. half_period=5 variant + budget=1 with trailing masked no-op fanout:
    //    gate_not(undriven n3 -> n0), gate_and(n0, undriven n3 -> n1), io_clock(5) -> n2.
    let net_hp5 = build_netlist(
        1,
        4,
        vec![
            gate1_comp(1, "gate_not", 3, 0),
            gate2_comp(2, "gate_and", 0, 3, 1),
            clock_comp(3, 2, 5),
        ],
    )?;
    let mut eng_hp5 = SimEngine::new();
    eng_hp5.load_netlist(net_hp5.clone(), LoadMode::ColdReset, &[]);
    assert_eq!(eng_hp5.step_single_tick(), Tick(1));

    let mut eng_hp5_reloaded = eng_hp5.clone();
    eng_hp5_reloaded.load_netlist(net_hp5.clone(), LoadMode::PreserveState, &[]);

    assert_eq!(
        eng_hp5.step_clock_edge(TickCount(0)),
        (StepClockOutcome::ClockEdgeReached, TickCount(4), Tick(5))
    );
    assert_eq!(
        eng_hp5_reloaded.step_clock_edge(TickCount(0)),
        (StepClockOutcome::ClockEdgeReached, TickCount(4), Tick(5))
    );
    let mut nodes_u = [0_u8; 4];
    let mut nodes_r = [0_u8; 4];
    eng_hp5.copy_node_states_to(&mut nodes_u);
    eng_hp5_reloaded.copy_node_states_to(&mut nodes_r);
    assert_eq!(nodes_u, [1, 0, 1, 0]);
    assert_eq!(nodes_r, nodes_u);

    // Starting at Tick(0) with budget=1: 1 active tick settles gate_not and leaves
    // masked gate_and in current_queue, which clear_idle_queue() fast-forwards past.
    let mut eng_budget1 = SimEngine::new();
    eng_budget1.load_netlist(net_hp5, LoadMode::ColdReset, &[]);
    assert_eq!(
        eng_budget1.step_clock_edge(TickCount(1)),
        (StepClockOutcome::ClockEdgeReached, TickCount(5), Tick(5))
    );
    let mut nodes_b1 = [0_u8; 4];
    eng_budget1.copy_node_states_to(&mut nodes_b1);
    assert_eq!(nodes_b1, [1, 0, 1, 0]);
    Ok(())
}

#[test]
fn idle_queue_double_poke_reverted_does_not_block_step_clock_edge_zero() -> Result<(), String> {
    let net = build_netlist(
        1,
        3,
        vec![
            switch_comp(1, 0, 0),
            gate1_comp(2, "gate_not", 0, 1),
            clock_comp(3, 2, 5),
        ],
    )?;
    let mut untouched = SimEngine::new();
    untouched.load_netlist(net.clone(), LoadMode::ColdReset, &[]);
    assert_eq!(untouched.step_single_tick(), Tick(1));

    // Same-tick 0 -> 1 -> 0 double-poke leaves gate_not in current_queue as a no-op.
    assert_eq!(
        untouched.apply_input_poke(ComponentId(1), InputKind::SwitchSet, LogicLevel::High),
        PokeOutcome::Applied
    );
    assert_eq!(
        untouched.apply_input_poke(ComponentId(1), InputKind::SwitchSet, LogicLevel::Low),
        PokeOutcome::Applied
    );

    let mut reloaded = untouched.clone();
    reloaded.load_netlist(net, LoadMode::PreserveState, &[]);

    assert_eq!(
        untouched.step_clock_edge(TickCount(0)),
        (StepClockOutcome::ClockEdgeReached, TickCount(4), Tick(5))
    );
    assert_eq!(
        reloaded.step_clock_edge(TickCount(0)),
        (StepClockOutcome::ClockEdgeReached, TickCount(4), Tick(5))
    );
    assert_eq!(untouched.node_state(NodeId(1)), Some(LogicLevel::High));
    assert_eq!(untouched.node_state(NodeId(2)), Some(LogicLevel::High));
    assert_eq!(reloaded.node_state(NodeId(1)), Some(LogicLevel::High));
    assert_eq!(reloaded.node_state(NodeId(2)), Some(LogicLevel::High));
    Ok(())
}

#[test]
fn advance_ticks_clears_idle_queue_and_advances_epoch_for_subsequent_pokes() -> Result<(), String> {
    // Clockless circuit: io_switch(0) -> n0, gate_not(n0 -> n1), gate_and(n1, n0 -> n2).
    // At Tick(1), gate_and is left in current_queue as a masked no-op with
    // scheduled_epoch[gate_and] == enqueue_epoch.
    let net = build_netlist(
        1,
        3,
        vec![
            switch_comp(1, 0, 0),
            gate1_comp(2, "gate_not", 0, 1),
            gate2_comp(3, "gate_and", 1, 0, 2),
        ],
    )?;
    let mut eng = SimEngine::new();
    eng.load_netlist(net, LoadMode::ColdReset, &[]);

    assert_eq!(eng.step_single_tick(), Tick(1));
    assert_eq!(eng.node_state(NodeId(1)), Some(LogicLevel::High));
    assert_eq!(eng.node_state(NodeId(2)), Some(LogicLevel::Low));

    // O(1) fast-forward clears current_queue AND advances enqueue_epoch so a
    // subsequent poke targeting gate_and is not deduplicated away.
    assert_eq!(eng.advance_ticks(TickCount(5)), Tick(6));

    assert_eq!(
        eng.apply_input_poke(ComponentId(1), InputKind::SwitchSet, LogicLevel::High),
        PokeOutcome::Applied
    );
    assert_eq!(eng.step_single_tick(), Tick(7));
    assert_eq!(eng.node_state(NodeId(2)), Some(LogicLevel::High));
    assert_eq!(eng.node_state(NodeId(1)), Some(LogicLevel::Low));
    Ok(())
}

#[test]
fn u64_max_tick_saturation_with_active_clocks() -> Result<(), String> {
    // HalfPeriodTicks(u64::MAX) O(1) fast-forward to Tick(u64::MAX - 2), edge at Tick(u64::MAX), then saturate.
    let net_max_hp = build_netlist(1, 1, vec![clock_comp(1, 0, u64::MAX)])?;
    let mut eng = SimEngine::new();
    eng.load_netlist(net_max_hp, LoadMode::ColdReset, &[]);

    assert_eq!(
        eng.advance_ticks(TickCount(u64::MAX - 2)),
        Tick(u64::MAX - 2)
    );
    assert_eq!(eng.node_state(NodeId(0)), Some(LogicLevel::Low));

    assert_eq!(
        eng.step_clock_edge(TickCount(0)),
        (
            StepClockOutcome::ClockEdgeReached,
            TickCount(2),
            Tick(u64::MAX)
        )
    );
    assert_eq!(eng.node_state(NodeId(0)), Some(LogicLevel::High));

    assert_eq!(eng.advance_ticks(TickCount(10)), Tick(u64::MAX));
    assert_eq!(eng.node_state(NodeId(0)), Some(LogicLevel::High));
    Ok(())
}

#[test]
fn step_clock_edge_min_edge_one_with_active_oscillator_budget_zero_vs_one() -> Result<(), String> {
    let net = build_netlist(
        1,
        2,
        vec![gate1_comp(1, "gate_not", 0, 0), clock_comp(2, 1, 10)],
    )?;
    let mut eng = SimEngine::new();
    eng.load_netlist(net, LoadMode::ColdReset, &[]);

    assert_eq!(eng.advance_ticks(TickCount(9)), Tick(9));
    assert_eq!(eng.node_state(NodeId(1)), Some(LogicLevel::Low));

    // At min_edge == 1 with active oscillator, budget=0 exhausts immediately without toggling clock.
    assert_eq!(
        eng.step_clock_edge(TickCount(0)),
        (StepClockOutcome::BudgetExhausted, TickCount(0), Tick(9))
    );
    assert_eq!(eng.node_state(NodeId(1)), Some(LogicLevel::Low));

    // budget=1 executes the 1 active tick and hits the clock edge cleanly.
    assert_eq!(
        eng.step_clock_edge(TickCount(1)),
        (StepClockOutcome::ClockEdgeReached, TickCount(1), Tick(10))
    );
    assert_eq!(eng.node_state(NodeId(1)), Some(LogicLevel::High));
    Ok(())
}

#[test]
fn preserve_state_clock_remaining_one_across_half_period_changes() -> Result<(), String> {
    let net5 = build_netlist(1, 1, vec![clock_comp(1, 0, 5)])?;
    let mut eng = SimEngine::new();
    eng.load_netlist(net5, LoadMode::ColdReset, &[]);

    assert_eq!(eng.advance_ticks(TickCount(4)), Tick(4));
    assert_eq!(eng.node_state(NodeId(0)), Some(LogicLevel::Low));

    // Grow half_period 5 -> 10 when ticks_until_next_edge == 1: keeps remaining == 1.
    let net10 = build_netlist(2, 1, vec![clock_comp(1, 0, 10)])?;
    eng.load_netlist(net10, LoadMode::PreserveState, &[]);
    assert_eq!(
        eng.step_clock_edge(TickCount(0)),
        (StepClockOutcome::ClockEdgeReached, TickCount(1), Tick(5))
    );
    assert_eq!(eng.node_state(NodeId(0)), Some(LogicLevel::High));

    // Advance 9 ticks so remaining == 1 again, then shrink 10 -> 1 (clamps min 1, no 0-underflow).
    assert_eq!(eng.advance_ticks(TickCount(9)), Tick(14));
    let net1 = build_netlist(3, 1, vec![clock_comp(1, 0, 1)])?;
    eng.load_netlist(net1, LoadMode::PreserveState, &[]);
    assert_eq!(
        eng.step_clock_edge(TickCount(0)),
        (StepClockOutcome::ClockEdgeReached, TickCount(1), Tick(15))
    );
    assert_eq!(eng.node_state(NodeId(0)), Some(LogicLevel::Low));
    Ok(())
}
