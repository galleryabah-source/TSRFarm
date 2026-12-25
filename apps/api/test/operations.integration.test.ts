        FOR EACH ROW EXECUTE FUNCTION tsrfarm.${failureFunctionName}()
      `);

      const rollbackEvidenceBefore=await readDeniedSaleEvidence();
      const forcedRollback=await stockApp.inject({
        method:"POST",url:salesUrl,headers:headers(ownerToken),
        payload:{
          ...salePayload,
          clientMutationId:"50000000-0000-4000-8000-000000000010",
          quantity:1,
          unitPrice:10000,
          buyerName:"Pembeli Rollback"
        }
      });
      assert.equal(forcedRollback.statusCode,500,
        `a failure while appending the stock movement must abort the sale transaction; response=${forcedRollback.body}`);
      const rollbackEvidenceAfter=await readDeniedSaleEvidence();
      assert.deepEqual(rollbackEvidenceAfter,rollbackEvidenceBefore,
        "sale row, stock balance, movement, revenue ledger and audit events must all roll back together");