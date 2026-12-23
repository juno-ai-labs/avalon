// docs:start
use rally::types::{
    Addressing, Agent, ClientEvent, CreateSessionRequest, FunctionTool, InputMessage, Item, Participant,
    PostEventsRequest, Role, SessionEventData, ToolResult,
};
// docs:end

#[tokio::main]
async fn main() -> Result<(), rally::Error> {
    // docs:start
    let client = rally::Client::from_env()?;

    let agent = Agent {
        addressing: Some(Addressing { agent_name: Some("Atlas".into()), ..Default::default() }),
        ..Agent::new("deepseek/deepseek-v4.1-flash-1214")
            .with_tools([FunctionTool::new("create_ticket").with_description("Files a ticket.").into()])
    };
    let request = CreateSessionRequest::new(agent)
        .with_participants([Participant::new("p_maya", "Maya"), Participant::new("p_theo", "Theo")]);
    let session = client.sessions().create(&request).await?;

    let message = InputMessage::new("Atlas, file a ticket for the demo.").with_author("p_maya");
    let mut pending: Vec<ClientEvent> = vec![message.into()];
    while !pending.is_empty() {
        // Posting the last result resumes the turn, which may ask for more calls.
        let events = std::mem::take(&mut pending);
        let posted = client.sessions().events(&session.id).create(&PostEventsRequest::new(events)).await?;
        for event in &posted.data {
            let SessionEventData::ItemDone(done) = &event.data else { continue };
            match &done.item {
                Item::FunctionCall(call) => {
                    let person = call.on_behalf_of.clone().flatten().unwrap_or_default();
                    println!("Running {} for {person}", call.name);
                    pending.push(ToolResult::new(&call.call_id, "Filed as TICKET-42").into());
                }
                Item::Message(message) if message.role == Role::Assistant => println!("{}", message.text()),
                _ => {}
            }
        }
    }
    // docs:end
    Ok(())
}
